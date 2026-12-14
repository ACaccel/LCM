import { useQuery } from "@tanstack/react-query";
import { selfBackupsQuery } from "../../api/queries";
import type { Backup, SelfBackups } from "../../api/types";
import { Banner } from "../../components/banner";
import { Card } from "../../components/card";
import { EmptyState } from "../../components/empty-state";
import { SettingRow } from "../../components/setting-row";
import { StatusBadge } from "../../components/status-badge";
import { Time } from "../../components/time";
import { Async } from "../../components/ui";
import { formatBytes } from "../../lib/format";
import { s } from "../../strings";
import { CopyButton } from "./copy-button";

/** Backups listed before the rest folds away. */
const SHOWN = 7;

/** The command that restores a backup on the host, with the data directory of a standard installation. */
export function restoreCommand(id: string): string {
  return `sudo systemctl stop lcm.service && sudo -u lcm /usr/local/bin/lcm admin restore --data-dir /var/lib/lcm ${id}`;
}

/** What became of the second copy of one backup, as a status and the reason when it failed. */
export function CopyState({ backup }: { backup: Backup }) {
  if (backup.copyState === "copied") return <StatusBadge state="ok" label={s.settings.selfBackup.copy.copied} />;
  if (backup.copyState === "failed") {
    return (
      <>
        <StatusBadge state="warn" label={s.settings.selfBackup.copy.failed} />
        {backup.copyError && <span className="set-note">{backup.copyError}</span>}
      </>
    );
  }
  return <StatusBadge state="off" label={s.settings.selfBackup.copy.none} />;
}

function BackupTable({ items }: { items: readonly Backup[] }) {
  return (
    <table className="t" aria-label={s.settings.selfBackup.title}>
      <thead>
        <tr>
          <th>{s.settings.selfBackup.columns.time}</th>
          <th>{s.settings.selfBackup.columns.result}</th>
          <th>{s.settings.selfBackup.columns.size}</th>
          <th>{s.settings.selfBackup.columns.copy}</th>
        </tr>
      </thead>
      <tbody>
        {items.map((b) => (
          <tr key={b.id}>
            <td>
              <Time at={b.startedAt} />
              {b.backupId && <span className="set-note">{b.backupId}</span>}
            </td>
            <td>
              <StatusBadge outcome={b.outcome === "succeeded" ? "succeeded" : b.outcome === "running" ? "running" : "failed"} />
              {b.error && <span className="set-note">{b.error}</span>}
            </td>
            <td className="small">{b.outcome === "succeeded" ? formatBytes(b.size) : "-"}</td>
            <td>{b.outcome === "succeeded" ? <CopyState backup={b} /> : <span className="muted">-</span>}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Body({ data }: { data: SelfBackups }) {
  if (!data.enabled) return <EmptyState title={s.settings.selfBackup.off} hint={s.settings.selfBackup.offHint} />;
  const made = data.items.filter((b) => b.outcome === "succeeded" && !b.prunedAt && b.backupId);
  const latest = made[0];
  const shown = data.items.slice(0, SHOWN);
  const rest = data.items.slice(SHOWN);
  return (
    <div className="stack">
      <div>
        <SettingRow
          label={s.settings.selfBackup.latest}
          value={latest ? (
            <>
              <Time at={latest.startedAt} /> <span className="muted">{formatBytes(latest.size)}</span>
            </>
          ) : (
            s.settings.selfBackup.none
          )}
        />
        <SettingRow
          label={s.settings.selfBackup.secondCopy}
          value={
            data.copyDir ? (
              <>
                <code>{data.copyDir}</code>
                {latest && (
                  <span className="set-note">
                    <CopyState backup={latest} />
                  </span>
                )}
              </>
            ) : (
              <>
                {s.settings.selfBackup.copy.none}
                <span className="set-note">{s.settings.selfBackup.copyHelp}</span>
              </>
            )
          }
        />
      </div>
      {data.items.length > 0 && <BackupTable items={shown} />}
      {rest.length > 0 && (
        <details>
          <summary>{s.settings.selfBackup.older(rest.length)}</summary>
          <BackupTable items={rest} />
        </details>
      )}
      <Banner
        tone="info"
        status={s.settings.selfBackup.restoreTitle}
        actions={latest ? <CopyButton text={restoreCommand(latest.backupId)} label={s.settings.accountPanel.copyCommand} /> : undefined}
      >
        {s.settings.selfBackup.restoreHelp}
        {latest && <code className="set-sub">{restoreCommand(latest.backupId)}</code>}
      </Banner>
    </div>
  );
}

/** LCM's own backups: when the last one was made, whether its second copy exists, and how to restore. */
export function SelfBackupsCard() {
  const q = useQuery(selfBackupsQuery());
  return (
    <Card title={s.settings.selfBackup.title} note={s.settings.selfBackup.about}>
      <Async q={q}>{(data) => <Body data={data} />}</Async>
    </Card>
  );
}
