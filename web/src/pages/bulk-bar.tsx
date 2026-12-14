import { useState } from "react";
import type { ActionName, ResourceSummary } from "../api/types";
import { s } from "../strings";
import { BULK_ACTIONS, BulkActionDialog } from "./bulk-action-dialog";

/** Rows a bulk action can select: managed services, the only resources group actions run on. */
export const selectable = (r: Pick<ResourceSummary, "type" | "phase">) => r.type === "service" && r.phase === "managed";

/**
 * Selection and launcher of batch actions. Services are ticked in the table or
 * picked together by a label; the preview then confirms the ordered plan and
 * its impact before anything runs.
 */
export function BulkBar({
  shown,
  selected,
  setSelected,
  onCancel,
}: {
  shown: readonly ResourceSummary[];
  selected: ReadonlySet<string>;
  setSelected: (next: Set<string>) => void;
  onCancel: () => void;
}) {
  const [action, setAction] = useState<ActionName>(BULK_ACTIONS[0] ?? "start");
  const [labelText, setLabelText] = useState("");
  const [open, setOpen] = useState(false);
  const [labelError, setLabelError] = useState("");

  function selectByLabel() {
    const [k, v] = labelText.trim().split("=", 2);
    if (!k || v === undefined) {
      setLabelError(s.bulk.labelHint);
      return;
    }
    const matched = shown.filter((r) => selectable(r) && r.labels[k] === v);
    if (matched.length === 0) {
      setLabelError(s.bulk.labelNone);
      return;
    }
    setLabelError("");
    const next = new Set(selected);
    for (const r of matched) next.add(r.name);
    setSelected(next);
  }

  return (
    <div className="rl-bulk">
      <div className="rl-bulk-bar" role="group" aria-label={s.bulk.bar}>
        <b className="rl-bulk-count">{s.bulk.selected(selected.size)}</b>
        <div className="rl-bulk-label">
          <label htmlFor="bulk-label" className="visually-hidden">
            {s.bulk.byLabel}
          </label>
          <input
            id="bulk-label"
            type="text"
            value={labelText}
            placeholder={s.bulk.labelPlaceholder}
            aria-label={s.bulk.byLabel}
            aria-invalid={labelError !== "" || undefined}
            onChange={(e) => {
              setLabelText(e.target.value);
              setLabelError("");
            }}
          />
          <button type="button" className="btn small" onClick={selectByLabel}>
            {s.bulk.selectByLabel}
          </button>
        </div>
        <span className="grow" />
        {selected.size > 0 && (
          <>
            <select id="bulk-action" aria-label={s.bulk.action} value={action} onChange={(e) => setAction(e.target.value as ActionName)}>
              {BULK_ACTIONS.map((a) => (
                <option key={a} value={a}>
                  {s.actionName[a] ?? a}
                </option>
              ))}
            </select>
            <button type="button" className="btn primary small" onClick={() => setOpen(true)}>
              {s.bulk.preview}
            </button>
          </>
        )}
        <button type="button" className="btn small" onClick={onCancel}>
          {s.bulk.cancel}
        </button>
      </div>
      <p className="meta rl-bulk-note">{labelError ? <span className="rl-bulk-error">{labelError}</span> : s.bulk.note}</p>
      {open && <BulkActionDialog names={[...selected].sort()} action={action} onClose={() => setOpen(false)} />}
    </div>
  );
}
