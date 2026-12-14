import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router";
import { client, unwrap } from "../../api/client";
import { qk } from "../../api/queries";
import type { RunMode } from "../../api/types";
import { Banner } from "../../components/banner";
import { ConfirmDialog } from "../../components/confirm-dialog";
import { useToast } from "../../components/toast";
import { s } from "../../strings";

/** Starts a run of the deployed policy by hand, live or as a dry run, and opens it in the runs drawer. */
export function ManualRunDialog({ policy, triggers, deployed, onClose }: { policy: string; triggers: readonly string[]; deployed: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const [mode, setMode] = useState<RunMode>("dry");
  const [trigger, setTrigger] = useState("");
  const [event, setEvent] = useState("{}");

  let parsed: unknown;
  let jsonError = false;
  if (event.trim()) {
    try {
      parsed = JSON.parse(event);
    } catch {
      jsonError = true;
    }
  }

  const m = useMutation({
    mutationFn: () =>
      unwrap(
        client.POST("/policies/{p}/runs", {
          params: { path: { p: policy } },
          body: { mode, ...(trigger ? { trigger } : {}), ...(parsed === undefined ? {} : { event: parsed }) },
        }),
      ),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: qk.runsAll() });
      void qc.invalidateQueries({ queryKey: qk.policies() });
      toast.success(s.editor.runStarted);
      onClose();
      void navigate(`/automation/runs?run=${encodeURIComponent(res.runId)}`);
    },
  });

  return (
    <ConfirmDialog
      title={s.editor.runTitle(policy)}
      tier="preview"
      confirmLabel={s.editor.runConfirm}
      disabled={!deployed || jsonError}
      busy={m.isPending}
      error={m.error}
      onClose={onClose}
      onConfirm={() => m.mutate()}
      body={
        <div className="stack">
          {!deployed && <Banner tone="warn">{s.editor.runNotDeployed}</Banner>}
          <fieldset className="plain-fieldset">
            <legend className="meta">{s.editor.runMode}</legend>
            <div className="row">
              {(["dry", "live"] as const).map((v) => (
                <label key={v} className="check">
                  <input type="radio" name="run-mode" checked={mode === v} onChange={() => setMode(v)} />
                  {s.runMode[v]}
                </label>
              ))}
            </div>
            {mode === "live" && <p className="meta">{s.editor.liveWarn}</p>}
          </fieldset>
          <div className="field">
            <label htmlFor="run-trigger">{s.editor.runTrigger}</label>
            <select id="run-trigger" value={trigger} onChange={(e) => setTrigger(e.target.value)}>
              <option value="">{s.editor.runAuto}</option>
              {triggers.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="run-event">{s.editor.runEvent}</label>
            <textarea id="run-event" rows={5} value={event} aria-invalid={jsonError || undefined} spellCheck={false} onChange={(e) => setEvent(e.target.value)} />
            {jsonError && <span className="hint error-text">{s.editor.invalidJson}</span>}
          </div>
        </div>
      }
    />
  );
}
