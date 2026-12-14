import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { FormEvent } from "react";
import { client, unwrap } from "../../api/client";
import { qk } from "../../api/queries";
import { Dialog } from "../../components/dialog";
import { useToast } from "../../components/toast";
import { ErrorBox, Field } from "../../components/ui";
import { s } from "../../strings";

/** The server's minimum, the same as `lcm admin set-password`. */
export const MIN_PASSWORD_LENGTH = 8;

/**
 * Changing the password: the current one, the new one twice. The server
 * checks the current password and ends every other session; this session
 * continues under a new cookie the browser stores by itself.
 */
export function ChangePasswordDialog({ onClose }: { onClose: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const qc = useQueryClient();
  const toast = useToast();
  const m = useMutation({
    mutationFn: () => unwrap(client.POST("/auth/password", { body: { currentPassword: current, newPassword: next } })),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.sessions() });
      toast.success(s.settings.password.done);
      onClose();
    },
  });
  // The server counts bytes, so a multi-byte password is long enough sooner.
  const tooShort = next !== "" && new TextEncoder().encode(next).length < MIN_PASSWORD_LENGTH;
  const mismatch = again !== "" && next !== again;
  const valid = current !== "" && next !== "" && !tooShort && next === again;
  function submit(e: FormEvent) {
    e.preventDefault();
    if (valid) m.mutate();
  }
  return (
    <Dialog title={s.settings.password.title} onClose={onClose} dirty={current !== "" || next !== "" || again !== ""} pending={m.isPending}>
      <form className="stack" onSubmit={submit}>
        <Field label={s.settings.password.current} htmlFor="pw-current">
          <input id="pw-current" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} data-autofocus />
        </Field>
        <Field label={s.settings.password.next} htmlFor="pw-next" hint={tooShort ? undefined : s.settings.password.nextHint(MIN_PASSWORD_LENGTH)}>
          <input id="pw-next" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} aria-invalid={tooShort} />
        </Field>
        {tooShort && <p className="banner error">{s.settings.password.tooShort(MIN_PASSWORD_LENGTH)}</p>}
        <Field label={s.settings.password.again} htmlFor="pw-again">
          <input id="pw-again" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} aria-invalid={mismatch} />
        </Field>
        {mismatch && <p className="banner error">{s.settings.password.mismatch}</p>}
        <p className="muted small">{s.settings.password.effect}</p>
        <ErrorBox error={m.error} />
        <div className="row end">
          <button type="button" className="btn" onClick={onClose}>
            {s.common.cancel}
          </button>
          <button type="submit" className="btn primary" disabled={!valid || m.isPending}>
            {s.settings.password.submit}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
