import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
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

/** Quotes a path for a POSIX shell when it holds more than plain path characters. */
function shellWord(text: string): string {
  return /^[A-Za-z0-9_./:@%+=,-]+$/.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`;
}

/** The backup directory LCM uses when LCM_SELF_BACKUP_DIR is not set. */
function defaultDir(dataDir: string): string {
  return `${dataDir.replace(/\/+$/, "")}/backups`;
}

/**
 * The command that restores a backup on the host. It names the data directory the server reports and, when the
 * backups are not in its backups/ directory, where they are: sudo does not pass on the server's environment.
 */
export function restoreCommand(id: string, dataDir: string, dir: string): string {
  const where = dir === defaultDir(dataDir) ? "" : ` --self-backup-dir ${shellWord(dir)}`;
  return `sudo systemctl stop lcm.service && sudo -u lcm /usr/local/bin/lcm admin restore --data-dir ${shellWord(dataDir)}${where} ${id}`;
}

function BackupTable({ items }: { items: readonly Backup[] }) {
  return (
    <table className="t" aria-label={s.settings.selfBackup.title}>
      <thead>
        <tr>
          <th>{s.settings.selfBackup.columns.time}</th>
          <th>{s.settings.selfBackup.columns.result}</th>
          <th>{s.settings.selfBackup.columns.size}</th>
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
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** The policies that take the backups, linked; or the reason nothing does. */
function PolicyRow({ policies }: { policies: SelfBackups["policies"] }) {
  const t = s.settings.selfBackup;
  if (policies.length === 0) return <Banner tone="warn">{t.policyNone}</Banner>;
  return (
    <>
      <SettingRow
        label={t.policy}
        value={policies.map((p, i) => (
          <span key={p.name}>
            {i > 0 && s.punct.list}
            <Link className="name" to={`/automation/policies/${encodeURIComponent(p.name)}`}>
              {p.name}
            </Link>
            {p.paused && <span className="ui-tag">{t.policyPaused}</span>}
          </span>
        ))}
      />
      {policies.every((p) => p.paused) && <Banner tone="warn">{t.policyPausedHint}</Banner>}
    </>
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
        <PolicyRow policies={data.policies} />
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
          label={s.settings.selfBackup.directory}
          value={
            <>
              <code>{data.dir}</code>
              {data.dir === defaultDir(data.dataDir) && <span className="set-note">{s.settings.selfBackup.sameDiskHelp}</span>}
            </>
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
        actions={latest ? <CopyButton text={restoreCommand(latest.backupId, data.dataDir, data.dir)} label={s.settings.accountPanel.copyCommand} /> : undefined}
      >
        {s.settings.selfBackup.restoreHelp}
        {latest && <code className="set-sub">{restoreCommand(latest.backupId, data.dataDir, data.dir)}</code>}
      </Banner>
    </div>
  );
}

/** LCM's own backups: when the last one was made, where they are kept, and how to restore. */
export function SelfBackupsCard() {
  const q = useQuery(selfBackupsQuery());
  return (
    <Card title={s.settings.selfBackup.title} note={s.settings.selfBackup.about}>
      <Async q={q}>{(data) => <Body data={data} />}</Async>
    </Card>
  );
}
