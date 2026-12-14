import { useQuery } from "@tanstack/react-query";
import { hostComponentsQuery } from "../../api/queries";
import type { HostComponent } from "../../api/types";
import { Banner } from "../../components/banner";
import { Card } from "../../components/card";
import { EmptyState } from "../../components/empty-state";
import { Fold } from "../../components/fold";
import { HealthWord, StatusBadge } from "../../components/status-badge";
import type { StatusTone } from "../../components/status-badge";
import { Async } from "../../components/ui";
import { docsUrl } from "../../lib/docs";
import { behind } from "../../lib/host-components";
import { s } from "../../strings";
import { CopyButton } from "./copy-button";
import "../../styles/settings.css";

// The install guide owns the update procedure.
const updateGuide = docsUrl("docs/install.md#rerun-and-check");

function componentState(state: HostComponent["state"]): { tone: StatusTone; label: string } {
  const label = s.settings.host.states[state] ?? state;
  switch (state) {
    case "up_to_date":
      return { tone: "ok", label };
    case "outdated":
    case "missing":
      return { tone: "warn", label };
    default:
      return { tone: "off", label };
  }
}

function Files({ component }: { component: HostComponent }) {
  if (component.state === "not_installed") return <span className="muted small">{s.settings.host.optional}</span>;
  const journal = component.journal ?? [];
  return (
    <>
      {journal.length > 0 && <p className="muted small set-note">{s.settings.host.journal(journal.length, journal.join(s.punct.list))}</p>}
      <Fold summary={s.settings.host.fileCount(component.files.length)}>
        <ul className="plain-list set-files">
          {component.files.map((f) => (
            <li key={f.path}>
              <code>{f.path}</code> <span className="muted">{s.settings.host.states[f.state] ?? f.state}</span>
              {f.installed && f.embedded && f.installed !== f.embedded && (
                <span className="muted small">
                  {" "}
                  {s.settings.host.hashes(f.installed, f.embedded)}
                </span>
              )}
              {f.detail && <span className="set-note"> {f.detail}</span>}
            </li>
          ))}
        </ul>
      </Fold>
    </>
  );
}

/**
 * The root-owned helper files on this host against what this build would
 * install, on the config tab of the machine LCM runs on. The server only
 * reads them, so an outdated component is brought up to date with the command
 * the notice gives, run by an administrator. `compact` is the side-column
 * form: one card, the update notice inside it, one component per row.
 */
export function HostComponentsCard({ compact = false }: { compact?: boolean }) {
  const q = useQuery(hostComponentsQuery());
  return (
    <Async q={q}>
      {(items) => {
        const old = items.filter(behind);
        if (compact) {
          return (
            <Card title={s.settings.host.title} flush>
              {old.length > 0 && (
                <div className="hc-update">
                  <StatusBadge state="warn" label={s.settings.host.needsUpdate} />
                  <p className="set-banner-line">{s.settings.host.updateText(old.map((c) => s.settings.host.names[c.name] ?? c.name).join(s.punct.list))}</p>
                  <code className="set-command">{s.hostDrift.command}</code>
                  <p className="muted small set-banner-line">{s.hostDrift.warning}</p>
                  <div className="hc-actions">
                    <CopyButton small text={s.hostDrift.command} label={s.settings.host.copyCommand} />
                    <a className="btn small" href={updateGuide} target="_blank" rel="noreferrer">
                      {s.hostDrift.docs}
                    </a>
                  </div>
                </div>
              )}
              {items.length === 0 ? (
                <EmptyState title={s.settings.host.cannotInspect} />
              ) : (
                <ul className="plain-list hc-list" aria-label={s.settings.host.title}>
                  {items.map((c) => (
                    <li key={c.name}>
                      <div className="hc-row">
                        <span className="name">{s.settings.host.names[c.name] ?? c.name}</span>
                        <HealthWord {...componentState(c.state)} />
                      </div>
                      <Files component={c} />
                    </li>
                  ))}
                </ul>
              )}
              <p className="muted small hc-about">{s.settings.host.about}</p>
            </Card>
          );
        }
        return (
          <>
            {old.length > 0 && (
              <Banner
                tone="warn"
                status={s.settings.host.needsUpdate}
                actions={
                  <>
                    <CopyButton text={s.hostDrift.command} label={s.settings.host.copyCommand} />
                    <a className="btn" href={updateGuide} target="_blank" rel="noreferrer">
                      {s.hostDrift.docs}
                    </a>
                  </>
                }
              >
                <p className="set-banner-line">{s.settings.host.updateText(old.map((c) => s.settings.host.names[c.name] ?? c.name).join(s.punct.list))}</p>
                <code className="set-command">{s.hostDrift.command}</code>
                <p className="muted small set-banner-line">{s.hostDrift.warning}</p>
              </Banner>
            )}
            <Card title={s.settings.host.title} note={s.settings.host.about} flush={items.length > 0}>
              {items.length === 0 ? (
                <EmptyState title={s.settings.host.cannotInspect} />
              ) : (
                <table className="t" aria-label={s.settings.host.title}>
                  <thead>
                    <tr>
                      <th>{s.common.status}</th>
                      <th>{s.settings.host.component}</th>
                      <th>{s.settings.host.files}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((c) => (
                      <tr key={c.name}>
                        <td className="st-col">
                          <HealthWord {...componentState(c.state)} />
                        </td>
                        <td className="name">{s.settings.host.names[c.name] ?? c.name}</td>
                        <td>
                          <Files component={c} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Card>
          </>
        );
      }}
    </Async>
  );
}
