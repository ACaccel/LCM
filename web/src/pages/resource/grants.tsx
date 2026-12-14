import { useQuery } from "@tanstack/react-query";
import { resourceGrantsQuery } from "../../api/queries";
import type { GrantCommand, GrantConnection, GrantItem, ResourceDetail, ResourceGrants } from "../../api/types";
import { Card as UiCard } from "../../components/card";
import { Fold } from "../../components/fold";
import { StatusBadge } from "../../components/status-badge";
import { Card, CardGrid, StateLine } from "../../components/layout-blocks";
import type { Tone } from "../../components/layout-blocks";
import { useToast } from "../../components/toast";
import { Banner } from "../../components/banner";
import { ErrorBox } from "../../components/ui";
import { translate } from "../../lib/messages";
import { s } from "../../strings";

const TONE: Record<GrantItem["state"], Tone> = {
  granted: "ok",
  waiting: "warn",
  manual: "warn",
  notRequired: "idle",
  off: "idle",
  unused: "idle",
  unknown: "idle",
};

/** The name of an item, or its key for one this console does not know (a newer server). */
export function itemName(key: string): string {
  return (s.grants.item as Record<string, { name: string } | undefined>)[key]?.name ?? key;
}

function itemHelp(key: string): string {
  return (s.grants.item as Record<string, { help: string } | undefined>)[key]?.help ?? "";
}

/** A line of text to copy, shown in a block with its copy button. */
export function CommandLine({ text }: { text: string }) {
  const toast = useToast();
  return (
    <div className="command-line">
      <pre className="block">{text}</pre>
      <button type="button" className="btn small" onClick={() => void navigator.clipboard?.writeText(text).then(() => toast.success(s.common.copied))}>
        {s.common.copy}
      </button>
    </div>
  );
}

function CommandBlock({ command }: { command: GrantCommand }) {
  const names = command.items.map(itemName).join(s.punct.list);
  return (
    <div className="stack tight">
      <p>{s.grants.commandOpens(names)}</p>
      <CommandLine text={command.line} />
      <p className="meta">
        {command.existing ? s.grants.commandReplaces : s.grants.commandNew}
        {command.existing && command.changes.length > 0 && ` ${s.grants.commandAdds(command.changes.join(s.punct.list))}`}
      </p>
    </div>
  );
}

function ConnectionBlock({ connection }: { connection: GrantConnection }) {
  const ok = connection.state === "ok";
  return (
    <section className="stack tight">
      <h3>{s.grants.connection.title}</h3>
      <StateLine tone={ok ? "ok" : "warn"} value={s.grants.connection.state[connection.state]} />
      {!ok && (
        <>
          <p className="meta">{s.grants.connection.help}</p>
          {connection.snippet && (
            <>
              <p>{s.grants.connection.snippet}</p>
              <CommandLine text={connection.snippet} />
            </>
          )}
          {connection.secretCommand && (
            <>
              <p>{s.grants.connection.secret}</p>
              <CommandLine text={connection.secretCommand} />
            </>
          )}
          {connection.restartCommand && (
            <>
              <p>{s.grants.connection.restart}</p>
              <CommandLine text={connection.restartCommand} />
            </>
          )}
        </>
      )}
    </section>
  );
}

/**
 * The items of a resource and what the host grants for each, with the one
 * root command that opens what is missing. The plan of the wizard and the
 * grants of a created resource have this shape, so both show it here. Grants
 * are set only by root on the host: this view reads them and shows the
 * command, and never runs it.
 */
export function GrantsView({ grants }: { grants: Pick<ResourceGrants, "host" | "items" | "commands" | "connection"> }) {
  const { host, items, commands, connection } = grants;
  const revokes = items.filter((i) => i.revoke);
  return (
    <div className="stack">
      {!host.readable && host.reason && <Banner tone="warn">{translate(host.reason)}</Banner>}
      <CardGrid min={230}>
        {items.map((i) => (
          <Card key={i.key} title={itemName(i.key)} state={<StateLine tone={TONE[i.state]} value={s.grants.state[i.state]} />}>
            <p className="meta">{itemHelp(i.key)}</p>
            {i.detail && <p className="meta">{translate(i.detail)}</p>}
          </Card>
        ))}
      </CardGrid>
      {commands.length > 0 && (
        <section className="stack tight">
          <h3>{s.grants.commandTitle}</h3>
          <p className="meta">{s.grants.commandHelp}</p>
          {commands.map((c) => (
            <CommandBlock key={c.id} command={c} />
          ))}
        </section>
      )}
      {connection && <ConnectionBlock connection={connection} />}
      {revokes.length > 0 && (
        <Fold summary={s.grants.revokeTitle}>
          <div className="stack tight">
            {revokes.map((i) => (
              <div key={i.key} className="stack tight">
                <b>{itemName(i.key)}</b>
                {i.revoke?.kind === "command" ? (
                  <>
                    <p className="meta">{s.grants.revokeCommand}</p>
                    <CommandLine text={i.revoke.command ?? ""} />
                  </>
                ) : (
                  <p className="meta">{s.grants.revokeEntry}</p>
                )}
              </div>
            ))}
          </div>
        </Fold>
      )}
    </div>
  );
}

const BADGE: Record<GrantItem["state"], "ok" | "warn" | "off"> = {
  granted: "ok",
  waiting: "warn",
  manual: "warn",
  notRequired: "off",
  off: "off",
  unused: "off",
  unknown: "off",
};

/**
 * What the host grants LCM for this resource, as a card: each item with its
 * state, the root command that opens what is missing (copyable) and, folded,
 * how to take a grant back. Items the operator waits for are read again every
 * few seconds, so a command run in a terminal shows up without a reload.
 */
export function GrantsCard({ detail, selector }: { detail: ResourceDetail; selector: string }) {
  const q = useQuery({ ...resourceGrantsQuery(selector), enabled: detail.phase === "managed" });
  if (detail.phase !== "managed") return null;
  const grants = q.data;
  const revokes = grants?.items.filter((i) => i.revoke) ?? [];
  return (
    <UiCard title={s.rd.grants.title} note={s.rd.grants.note} flush>
      <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
      {grants && !grants.host.readable && grants.host.reason && <div className="rd-li muted small">{translate(grants.host.reason)}</div>}
      {grants?.items.map((i) => (
        <div key={i.key} className="rd-li" title={itemHelp(i.key)}>
          <div className="what">
            {itemName(i.key)}
            {i.detail && <div className="sub">{translate(i.detail)}</div>}
          </div>
          <StatusBadge tone={BADGE[i.state]} label={s.grants.state[i.state]} />
        </div>
      ))}
      {grants && grants.commands.length > 0 && (
        <div className="ui-card-b stack">
          {grants.commands.map((c) => (
            <div key={c.id} className="stack tight">
              <p className="muted small">{s.grants.commandOpens(c.items.map(itemName).join(s.punct.list))}</p>
              <CommandLine text={c.line} />
            </div>
          ))}
        </div>
      )}
      {grants?.connection && grants.connection.state !== "ok" && (
        <div className="ui-card-b stack">
          <ConnectionBlock connection={grants.connection} />
        </div>
      )}
      {revokes.length > 0 && (
        <Fold summary={s.rd.grants.revoke}>
          <div className="stack tight">
            {revokes.map((i) => (
              <div key={i.key} className="stack tight">
                <b>{itemName(i.key)}</b>
                {i.revoke?.kind === "command" ? (
                  <>
                    <p className="muted small">{s.grants.revokeCommand}</p>
                    <CommandLine text={i.revoke.command ?? ""} />
                  </>
                ) : (
                  <p className="muted small">{s.grants.revokeEntry}</p>
                )}
              </div>
            ))}
          </div>
        </Fold>
      )}
    </UiCard>
  );
}
