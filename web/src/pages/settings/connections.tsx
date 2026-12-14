import { useQuery } from "@tanstack/react-query";
import { connectionsQuery } from "../../api/queries";
import type { Connection } from "../../api/types";
import { Card } from "../../components/card";
import { SettingRow } from "../../components/setting-row";
import { Async } from "../../components/ui";
import { s } from "../../strings";

const actionName = (a: string): string => (s.actionName as Record<string, string>)[a] ?? a;

/** What a host connection allows, read only: the connections file is the only place it changes. */
function connectionTitle(name: string, titled: boolean | undefined) {
  return titled ? (
    <>
      {s.settings.connections.title}
      {s.punct.colon}
      <code>{name}</code>
    </>
  ) : (
    <code>{name}</code>
  );
}

export function ConnectionCard({ connection: c, titled }: { connection: Connection; titled?: boolean }) {
  return (
    <Card
      title={connectionTitle(c.name, titled)}
      note={s.settings.connections.types[c.type] ?? c.type} flush>
      <SettingRow label={s.settings.connections.allowActions} value={c.allowActions.map(actionName).join(s.punct.list) || s.settings.connections.noActions} />
      <SettingRow label={s.settings.connections.allowResources} value={c.allowResources.join(s.punct.list) || s.settings.connections.noResources} />
    </Card>
  );
}

/**
 * Host connections that no resource uses, so they appear nowhere else. A
 * connection a resource uses is shown on that resource's config tab.
 */
export function UnusedConnections() {
  const q = useQuery(connectionsQuery());
  return (
    <Async q={q}>
      {(items) => {
        const unused = items.filter((c) => c.resources.length === 0);
        if (unused.length === 0) return null;
        return (
          <section>
            <h2 className="set-section">
              {s.settings.connections.unusedTitle}
              <span className="note">{s.settings.connections.hostOnly}</span>
            </h2>
            <div className="set-cards">
              {unused.map((c) => (
                <ConnectionCard key={c.name} connection={c} />
              ))}
            </div>
          </section>
        );
      }}
    </Async>
  );
}

/** The connection a router resource uses, on its config tab; the file that defines it is changed on the host, not here. */
export function ResourceConnectionCard({ name }: { name: string }) {
  const q = useQuery(connectionsQuery());
  return (
    <Async q={q}>
      {(items) => {
        const c = items.find((x) => x.name === name);
        return (
          <>
            {c ? <ConnectionCard connection={c} titled /> : <Card title={connectionTitle(name, true)}>{s.settings.connections.notFound}</Card>}
            <p className="muted small">{s.settings.connections.hostOnlyNote}</p>
          </>
        );
      }}
    </Async>
  );
}
