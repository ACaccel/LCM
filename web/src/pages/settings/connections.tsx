import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { connectionsQuery } from "../../api/queries";
import { Card, CardGrid, Facts } from "../../components/layout-blocks";
import { StatusLine } from "../../components/status-line";
import { Async } from "../../components/ui";
import { s } from "../../strings";

const actionName = (a: string): string => (s.actionName as Record<string, string>)[a] ?? a;

/** Host-configured connections, read only: they change only in the host's connections file. */
export function ConnectionsPanel() {
  const q = useQuery(connectionsQuery());
  return (
    <div className="stack">
      <Async q={q}>
        {(items) =>
          items.length === 0 ? (
            <StatusLine tone="neutral" headline={s.settings.connections.empty} />
          ) : (
            <>
              <StatusLine tone="ok" headline={s.settings.connections.count(items.length)} facts={[s.settings.connections.hostOnly]} />
              <div className="settings-cards">
                <CardGrid min={320}>
                  {items.map((c) => (
                    <Card key={c.name} title={<code>{c.name}</code>} about={s.settings.connections.types[c.type] ?? c.type}>
                      <Facts
                        items={[
                          {
                            label: s.settings.connections.allowActions,
                            value: c.allowActions.map(actionName).join(s.punct.list) || s.settings.connections.noActions,
                          },
                          {
                            label: s.settings.connections.allowResources,
                            value: c.allowResources.join(s.punct.list) || s.settings.connections.noResources,
                          },
                          {
                            label: s.settings.connections.resources,
                            value:
                              c.resources.length === 0
                                ? s.common.none
                                : c.resources.map((r, i) => (
                                    <span key={r}>
                                      {i > 0 && s.punct.list}
                                      <Link to={`/resources/${encodeURIComponent(r)}`}>{r}</Link>
                                    </span>
                                  )),
                          },
                        ]}
                      />
                    </Card>
                  ))}
                </CardGrid>
              </div>
            </>
          )
        }
      </Async>
    </div>
  );
}
