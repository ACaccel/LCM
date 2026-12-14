import type { ReactNode } from "react";

export type BannerTone = "bad" | "warn" | "ok" | "info" | "off";

/**
 * A condition that needs the reader's eye, above the page content: a tone, a
 * status word (such as "Outcome unconfirmed"), the sentence and the actions
 * that resolve it.
 */
export function Banner({ tone, status, children, actions }: { tone: BannerTone; status?: ReactNode; children: ReactNode; actions?: ReactNode }) {
  return (
    <div className={`ui-banner ${tone}`} role={tone === "bad" ? "alert" : "status"}>
      {status && <span className={`status ${tone}`}>{status}</span>}
      <div className="grow">{children}</div>
      {actions && <div className="ui-banner-acts">{actions}</div>}
    </div>
  );
}
