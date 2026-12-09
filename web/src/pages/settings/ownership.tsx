import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { client, unwrap } from "../../api/client";
import { ownershipQuery, qk } from "../../api/queries";
import type { Ownership } from "../../api/types";
import { ActionMenu } from "../../components/action-menu";
import { ConfirmDialog } from "../../components/dialog";
import { StatusLine } from "../../components/status-line";
import { Async, Pill, Tag } from "../../components/ui";
import { shortVersion } from "../../lib/format";
import { s } from "../../strings";
import { About, ItemList, ItemRow } from "./rows";

type Pending = { kind: "git" | "current" | "release"; item: Ownership };

function StateBadges({ o }: { o: Ownership }) {
  const out = [];
  if (o.conflict) out.push(<Pill key="c" view={{ tone: "bad", icon: "✕", label: s.ownership.conflict }} />);
  if (o.drifted) out.push(<Pill key="d" view={{ tone: "warn", icon: "▲", label: s.ownership.drifted }} />);
  if (o.orphaned) out.push(<Pill key="o" view={{ tone: "warn", icon: "▲", label: s.ownership.orphaned }} />);
  if (o.missing) out.push(<Tag key="m">{s.settings.ownership.missing}</Tag>);
  // In sync is the normal case and says nothing; only deviations are badges.
  return <>{out}</>;
}

export function OwnershipPanel() {
  const q = useQuery(ownershipQuery());
  const qc = useQueryClient();
  const [pending, setPending] = useState<Pending | null>(null);
  const invalidate = () => {
    setPending(null);
    void qc.invalidateQueries({ queryKey: qk.ownership() });
    void qc.invalidateQueries({ queryKey: qk.resourcesAll() });
    void qc.invalidateQueries({ queryKey: qk.policies() });
  };
  const kindPath = (o: Ownership) => o.kind.toLowerCase() as "resource" | "policy" | "module";
  const resolve = useMutation({
    mutationFn: ({ item, use }: { item: Ownership; use: "git" | "current" }) =>
      unwrap(client.POST("/config/ownership/{kind}/{name}/resolve", { params: { path: { kind: kindPath(item), name: item.name } }, body: { use } })),
    onSuccess: invalidate,
  });
  const release = useMutation({
    mutationFn: (item: Ownership) => unwrap(client.DELETE("/config/ownership/{kind}/{name}", { params: { path: { kind: kindPath(item), name: item.name } } })),
    onSuccess: invalidate,
  });

  return (
    <div className="stack">
      <Async q={q}>
        {(items) => {
          const conflicts = items.filter((o) => o.conflict).length;
          const drifted = items.filter((o) => o.drifted && !o.conflict).length;
          return (
            <>
              {items.length === 0 ? (
                <StatusLine tone="neutral" headline={s.settings.ownership.empty} />
              ) : conflicts > 0 ? (
                <StatusLine tone="bad" headline={s.settings.ownership.conflicts(conflicts)} facts={[s.settings.ownership.managed(items.length)]} />
              ) : drifted > 0 ? (
                <StatusLine tone="warn" headline={s.settings.ownership.drifted(drifted)} facts={[s.settings.ownership.managed(items.length)]} />
              ) : (
                <StatusLine tone="ok" headline={s.settings.ownership.noConflicts} facts={[s.settings.ownership.managed(items.length)]} />
              )}
              {items.length > 0 && (
                <ItemList label={s.settings.tabs.ownership}>
                  {items.map((o) => (
                    <ItemRow
                      key={`${o.kind}/${o.name}`}
                      title={
                        o.kind === "Resource" && !o.missing ? (
                          <Link to={`/resources/${encodeURIComponent(o.name)}/config`}>{o.name}</Link>
                        ) : o.kind === "Policy" && !o.missing ? (
                          <Link to={`/automation/policies/${encodeURIComponent(o.name)}`}>{o.name}</Link>
                        ) : (
                          o.name
                        )
                      }
                      badges={<StateBadges o={o} />}
                      meta={
                        <>
                          <span>{o.kind}</span>
                          <span>
                            {s.settings.ownership.source}: {o.source}
                          </span>
                        </>
                      }
                      actions={
                        <>
                          {(o.drifted || o.conflict) && (
                            <>
                              <button type="button" className="btn small" onClick={() => setPending({ kind: "git", item: o })}>
                                {s.config.resolveGit}
                              </button>
                              <button type="button" className="btn small" onClick={() => setPending({ kind: "current", item: o })}>
                                {s.config.resolveCurrent}
                              </button>
                            </>
                          )}
                          <ActionMenu compact items={[{ key: "release", label: s.config.release, danger: true, onSelect: () => setPending({ kind: "release", item: o }) }]} />
                        </>
                      }
                      details={
                        <dl className="kv">
                          <dt>{s.config.path}</dt>
                          <dd>
                            <code>{o.path}</code>
                          </dd>
                          <dt>{s.settings.ownership.commit}</dt>
                          <dd>
                            <code title={o.commit}>{shortVersion(o.commit)}</code>
                          </dd>
                        </dl>
                      }
                    />
                  ))}
                </ItemList>
              )}
            </>
          );
        }}
      </Async>
      <About>{s.settings.ownership.help}</About>
      {pending && (
        <ConfirmDialog
          title={`${pending.kind === "git" ? s.config.resolveGit : pending.kind === "current" ? s.config.resolveCurrent : s.config.release}: ${pending.item.name}`}
          confirmLabel={pending.kind === "git" ? s.config.resolveGit : pending.kind === "current" ? s.config.resolveCurrent : s.config.release}
          body={pending.kind === "git" ? s.config.confirmGit : pending.kind === "current" ? s.config.confirmCurrent : s.config.confirmRelease}
          danger={pending.kind !== "current"}
          busy={resolve.isPending || release.isPending}
          error={resolve.error ?? release.error}
          onClose={() => setPending(null)}
          onConfirm={() => (pending.kind === "release" ? release.mutate(pending.item) : resolve.mutate({ item: pending.item, use: pending.kind }))}
        />
      )}
    </div>
  );
}
