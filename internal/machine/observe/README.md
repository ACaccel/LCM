# Local observation primitives

Package `observe` supplies read-only Linux snapshots and bounded system-journal polling for the Machine resource type. It does not install tools, change privileges, operate power, compute health or CPU utilization, schedule work or persist checkpoints. The Machine coordinator owns those, and no parent Machine model is required.

What operators see of these observations is in [machines.md](../../../docs/machines.md#observations-and-health). This page is the contract for maintainers. Construction validates deployment-owned allowlists and limits before any I/O.

## Snapshots

`NewLinux(Config, execx.Runner, System, clock.Clock)` constructs a `Probe`. A nil `System` and a nil clock select OS reads and real time. A runner is required when units are configured.

`Observe(ctx)` returns a versioned `Snapshot` with an independent `Sample[T].Coverage` for each source:

- identity, boot ID, OS and init system, uptime
- CPU, load, memory and swap
- the selected filesystems' capacity and inodes
- the operational state of the selected interfaces
- pressure stall information (PSI), optional
- the states of the selected systemd units

### Values

- Identity is the domain-separated SHA-256 of a validated machine-id. The raw value never enters results or errors. Cloned machine-ids stay indistinguishable. Boot IDs use lowercase UUID notation independently of device identity.
- CPU counters are cumulative ticks, and guest ticks are already included in user and nice. The parent persists baselines and calculates deltas, resetting utilization to unknown for the first sample, boot changes, counter resets and stale intervals. The CPU count accompanies the raw load averages.
- Memory and filesystem sizes are bytes, PSI totals are microseconds, and uptime is a `time.Duration` (nanoseconds when encoded as JSON).
- Zero inode counts do not establish inode availability. Interface state `unknown` is an observed kernel state, not a healthy-link assertion.

### Coverage

- `Available` means the source was read and parsed, not that the machine is healthy.
- A failed sample holds zero values, never a cached observation.
- A nil error from `Observe` means polling completed, so callers inspect coverage. Caller cancellation returns `ctx.Err()` together with the partial snapshot.

### Sources and limits

Reads use fixed `/etc`, `/usr/lib`, `/proc` and `/sys` paths. There is no process, filesystem, interface or unit discovery. An empty list reads nothing for its source, and PSI is off by default.

| Allowlist | Entries | Entry rules |
|---|---|---|
| Filesystems | 32 | Clean absolute paths. |
| Interfaces | 32 | Literal names of at most 15 characters. |
| Units | 64 | Literal ASCII names with a recognized systemd suffix. Globs, escaped unit names and option-like names are rejected. |

| Limit | Default | Valid range |
|---|---|---|
| File read | 1 MiB | fixed |
| Command timeout | 5 seconds | 100 ms to 30 seconds |
| Command output | 1 MiB | 1 KiB to 4 MiB |

- Units are queried serially with `systemctl show` and fixed properties.
- The parent should also supply an overall observation deadline.
- `System` and `FSStats` allow deterministic filesystem and syscall tests.
- Reads and `statfs` are synchronous: context cancellation cannot interrupt a blocked kernel filesystem operation.
- Operators should allowlist local filesystems. The package does not prove that a path is a mount point or exclude network mounts behind symlinks.

## Journal polling

`NewJournal(JournalConfig, execx.Runner, clock.Clock)` constructs a `JournalReader`, and `Poll(ctx, JournalRequest)` returns a `JournalBatch`. A runner is required when units are configured.

- The default request selects the configured units. A request may select a subset and never adds units.
- An empty host allowlist disables polling.
- Only accessible system journals in the default namespace are queried. User journals, remote journals and other namespaces are outside coverage.

`FieldVersion` is the normalized v1 schema, not a systemd version. Unknown configured versions fail construction.

The command needs support for JSON output, `--output-fields` and oldest-first `--lines=+N`. Unsupported flags report unsupported coverage, without falling back to broader output. The [journalctl manual](https://www.freedesktop.org/software/systemd/man/latest/journalctl.html) describes source permissions, output fields and cursor semantics.

### Limits

| `JournalLimits` | Default | Host maximum |
|---|---|---|
| Consumed rows | 256 | 2048 |
| Output | 1 MiB | 4 MiB |
| Lookback | 24 hours | 7 days |

- A request can reduce these limits, never raise them.
- Every query has explicit since and until bounds. A `Since` older than the lookback window is clamped, with a `lookback_exceeded` gap.
- One extra row determines `More`. A batch limit is pending work, not proof of event loss.
- Output truncation discards the entire command result, because `execx` retains only a tail.

### Parsing and event content

The parser accepts one JSON object per line. It rejects duplicate keys, duplicate cursors and invalid scalar types, and validates the required cursor, time and boot fields. Binary, multivalued and null selected fields fail closed. Unknown fields are discarded.

Exported events contain only:

- the v1 schema metadata and an opaque cursor
- the fixed source, the source and receive times, and the boot ID
- the unit, the severity, the generic `unit_log` classification and the historical tag

There is no MESSAGE, environment, command line, stack trace, hostname, PID or UID retention. PID and UID only attribute PID 1 root manager records to a unit through `UNIT`. Other writers cannot use that field to impersonate selected units. No OOM, crash or causal classification is inferred from free text.

### Checkpoint contract

1. Use the same source and unit selection for a cursor. Cursors are private opaque strings, never sortable timestamps. When the selection changes, start a new checkpoint explicitly.
2. A cursor request seeks inclusively and verifies exact equality with the first row before consuming subsequent rows. A missing or mismatched anchor reports `cursor_unavailable` and retains the old checkpoint.
3. Rotation, vacuum, changed permissions and an anchor outside the lookback window may be indistinguishable. No automatic fallback skips history silently: the parent records the gap and resets the cursor explicitly when it accepts a new bounded scan.
4. `Scanned` counts validated consumed rows, excluding the anchor and the lookahead. Rows without allowed attribution are filtered but still advance `NextCursor`, so checkpoints progress without persisting unrelated metadata. Filtered rows also count toward the batch limit.
5. Persist events, deduplication keys `(source, cursor)`, gaps and `NextCursor` atomically before publication. Repeating an uncommitted request is safe: the reader has no checkpoint files or internal cursor state.
6. Cancellation, command failure, malformed output, permission diagnostics and truncation return no events and preserve the request cursor. Apart from invalid requests and caller cancellation, source failures appear in coverage, not as method errors.
7. Use `Historical` for entire recovery batches, or `HistoricalBefore` for a durable live watermark. The parent suppresses live notifications for historical events and owns deduplication, retention and backoff.

### Coverage limits

Even successful polling has `Partial` coverage: selected units, caller-visible records and a bounded time window only. Persistence, retention and complete journal access are unverified.

- Some rotation, retention, clock and permission gaps cannot be detected from journalctl output. No event-loss count is invented.
- An empty batch does not prove that no OS events occurred.
- Diagnostics map to stable reason codes. Arbitrary stderr is never returned.
- Malformed or oversized rows may need a recorded gap and explicit parent recovery, not repeated checkpoint advancement.

## Validation

Tests use `execx.Fake`, an injected clock, synthetic JSONL fixtures and a fake `System`, and never read the host journal. The real bounded file reader is tested only against a temporary synthetic file.

```sh
go test -race ./internal/machine/observe
go vet ./internal/machine/observe
golangci-lint run ./internal/machine/observe/...
golangci-lint fmt --diff internal/machine/observe
CGO_ENABLED=0 go build ./internal/machine/observe
```
