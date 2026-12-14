package api

import (
	"sync"
	"time"
)

// failureLimiter counts failed logins per client IP in a fixed window. It is
// deliberately simple: in-memory, reset on restart.
type failureLimiter struct {
	mu       sync.Mutex
	now      func() time.Time
	max      int
	window   time.Duration
	entries  map[string]*failureEntry
	lastScan time.Time
}

type failureEntry struct {
	count int
	start time.Time
}

func newFailureLimiter(now func() time.Time, max int, window time.Duration) *failureLimiter {
	return &failureLimiter{now: now, max: max, window: window, entries: map[string]*failureEntry{}}
}

// blocked reports whether key has used up its failures, and how long until
// the window resets.
func (l *failureLimiter) blocked(key string) (retryAfter time.Duration, blocked bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	e, ok := l.entries[key]
	if !ok {
		return 0, false
	}
	now := l.now()
	if now.Sub(e.start) >= l.window {
		delete(l.entries, key)
		return 0, false
	}
	if e.count >= l.max {
		return e.start.Add(l.window).Sub(now), true
	}
	return 0, false
}

// fail records a failed attempt.
func (l *failureLimiter) fail(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	l.sweep(now)
	e, ok := l.entries[key]
	if !ok || now.Sub(e.start) >= l.window {
		l.entries[key] = &failureEntry{count: 1, start: now}
		return
	}
	e.count++
}

// reset forgets key after a successful login.
func (l *failureLimiter) reset(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.entries, key)
}

// sweep drops expired entries at most once per window so memory stays
// bounded by the number of distinct failing clients in one window.
func (l *failureLimiter) sweep(now time.Time) {
	if now.Sub(l.lastScan) < l.window {
		return
	}
	l.lastScan = now
	for k, e := range l.entries {
		if now.Sub(e.start) >= l.window {
			delete(l.entries, k)
		}
	}
}

// bucketLimiter is a token bucket per key: a burst that refills at a steady
// rate. Like failureLimiter it is in memory and resets on restart.
type bucketLimiter struct {
	mu       sync.Mutex
	now      func() time.Time
	burst    float64
	refill   time.Duration
	buckets  map[string]*tokenBucket
	lastScan time.Time
}

type tokenBucket struct {
	tokens float64
	at     time.Time
}

// newBucketLimiter allows burst requests at once and one more per refill.
func newBucketLimiter(now func() time.Time, burst int, refill time.Duration) *bucketLimiter {
	return &bucketLimiter{now: now, burst: float64(burst), refill: refill, buckets: map[string]*tokenBucket{}}
}

// allow takes one token for key. When none is left it reports how long
// until one is.
func (l *bucketLimiter) allow(key string) (retryAfter time.Duration, ok bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	l.sweep(now)
	b, found := l.buckets[key]
	if !found {
		b = &tokenBucket{tokens: l.burst, at: now}
		l.buckets[key] = b
	}
	if elapsed := now.Sub(b.at); elapsed > 0 {
		b.tokens = min(l.burst, b.tokens+float64(elapsed)/float64(l.refill))
		b.at = now
	}
	if b.tokens < 1 {
		return time.Duration((1 - b.tokens) * float64(l.refill)), false
	}
	b.tokens--
	return 0, true
}

// sweep drops the buckets that have refilled completely, which behave like
// absent ones, at most once per full refill.
func (l *bucketLimiter) sweep(now time.Time) {
	full := time.Duration(l.burst * float64(l.refill))
	if now.Sub(l.lastScan) < full {
		return
	}
	l.lastScan = now
	for k, b := range l.buckets {
		if now.Sub(b.at) >= full {
			delete(l.buckets, k)
		}
	}
}
