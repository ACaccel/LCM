/**
 * Attention items the operator dismissed in this browser. Item ids are
 * stable while the same condition lasts and change when it happens again
 * (a new failed run, a new conflict commit), so a dismissal never hides a
 * new occurrence. Only the newest ids are kept.
 */
const storageKey = "lcm.dismissed";
const maxKept = 200;

export function dismissedIds(): ReadonlySet<string> {
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(storageKey) ?? "[]");
    return new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

/** Remembers a dismissal; false when the browser refuses storage. */
export function dismiss(id: string): boolean {
  try {
    const kept = [...dismissedIds()].filter((x) => x !== id);
    kept.push(id);
    window.localStorage.setItem(storageKey, JSON.stringify(kept.slice(-maxKept)));
    return true;
  } catch {
    return false;
  }
}
