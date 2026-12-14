import { useState } from "react";
import { useSearchParams } from "react-router";
import { daysAgo } from "../lib/automation";
import { toLocalInput } from "../lib/format";
import { s } from "../strings";
import { Segmented } from "./filter-chips";
import { Field } from "./ui";

const PRESETS = { today: 0, "7d": 6, "30d": 29 } as const;
type Preset = keyof typeof PRESETS;
export type RangeId = Preset | "custom";

/** The period the history tabs show: `from` is inclusive, `to` exclusive, both RFC 3339. */
export interface TimeRange {
  id: RangeId;
  from?: string;
  to?: string;
}

function instant(value: string | null): string | undefined {
  return value && Number.isFinite(Date.parse(value)) ? value : undefined;
}

/**
 * The range in the URL (`range`, plus `from` and `to` for a custom one). A
 * link with only `from` or `to`, as older addresses have, is a custom range.
 * Presets end at the start of a day, so the value is stable within a day and
 * does not refetch on every render.
 */
export function useTimeRange(): TimeRange {
  const [params] = useSearchParams();
  const range = params.get("range");
  const from = instant(params.get("from"));
  const to = instant(params.get("to"));
  if (range && range in PRESETS) return { id: range as Preset, from: daysAgo(PRESETS[range as Preset]).toISOString() };
  if (range === "custom" || from || to) return { id: "custom", from, to };
  return { id: "today", from: daysAgo(0).toISOString() };
}

/** The query string the tabs of one page carry along so they keep one shared range. */
export function rangeSearch(params: URLSearchParams): string {
  const next = new URLSearchParams();
  for (const key of ["range", "from", "to"]) {
    const v = params.get(key);
    if (v) next.set(key, v);
  }
  const text = next.toString();
  return text ? `?${text}` : "";
}

/** "Today | 7 days | 30 days | Custom"; Custom reveals the from and to inputs. */
export function RangeSwitch() {
  const [params, setParams] = useSearchParams();
  const range = useTimeRange();
  // The inputs keep what was typed; only a valid, ordered range reaches the URL.
  const [typed, setTyped] = useState(() => ({ from: toLocalInput(range.from), to: toLocalInput(range.to) }));
  const [invalid, setInvalid] = useState(false);

  function update(change: (next: URLSearchParams) => void) {
    const next = new URLSearchParams(params);
    change(next);
    setParams(next, { replace: true });
  }

  function pick(id: RangeId) {
    setInvalid(false);
    update((next) => {
      next.set("range", id);
      if (id !== "custom") {
        next.delete("from");
        next.delete("to");
      }
    });
  }

  function setTime(name: "from" | "to", value: string) {
    const draft = { ...typed, [name]: value };
    setTyped(draft);
    const a = draft.from ? new Date(draft.from) : null;
    const b = draft.to ? new Date(draft.to) : null;
    if ((a && Number.isNaN(a.getTime())) || (b && Number.isNaN(b.getTime())) || (a && b && a >= b)) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    update((next) => {
      next.set("range", "custom");
      for (const [key, d] of [["from", a], ["to", b]] as const) {
        if (d) next.set(key, d.toISOString());
        else next.delete(key);
      }
    });
  }

  return (
    <div className="range-switch">
      <Segmented<RangeId>
        label={s.history.rangeLabel}
        options={(["today", "7d", "30d", "custom"] as const).map((id) => ({ value: id, label: s.history.range[id] ?? id }))}
        value={range.id}
        onChange={pick}
      />
      {range.id === "custom" && (
        <div className="range-custom">
          <Field label={s.timeline.from} htmlFor="range-from">
            <input id="range-from" type="datetime-local" value={typed.from} onChange={(e) => setTime("from", e.target.value)} />
          </Field>
          <Field label={s.timeline.to} htmlFor="range-to">
            <input id="range-to" type="datetime-local" value={typed.to} onChange={(e) => setTime("to", e.target.value)} />
          </Field>
          {invalid && (
            <p className="banner error" role="alert">
              {s.timeline.rangeInvalid}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
