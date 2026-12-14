import { useInfiniteQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";
import { alertListQuery } from "../api/queries";
import type { Alert } from "../api/types";
import { ChipFilter } from "../components/chip-filter";
import { LogList, LogRow } from "../components/log-list";
import type { TimeRange } from "../components/range-switch";
import { Empty, ErrorBox, Pill, Spinner, Tag } from "../components/ui";
import { whenLabel } from "../lib/automation";
import { docsUrl } from "../lib/docs";
import { formatDateTime } from "../lib/format";
import { severityView } from "../lib/status";
import { s } from "../strings";

// The API reference owns how external tools send alerts to LCM.
const alertsGuide = docsUrl("docs/api.md#inbound-endpoints");

const STATES = ["firing", "resolved", "all"] as const;
type State = (typeof STATES)[number];

function matches(a: Alert, text: string): boolean {
  const needle = text.trim().toLowerCase();
  if (!needle) return true;
  const labels = Object.entries(a.labels ?? {}).map(([k, v]) => `${k}=${v}`);
  return [a.name, a.resource ?? "", a.source, a.message ?? "", ...labels].some((x) => x.toLowerCase().includes(needle));
}

/** A firing alert is always current; a resolved one belongs to the range when it was resolved inside it. */
function inRange(a: Alert, range: TimeRange): boolean {
  if (!a.resolvedAt) return true;
  const at = Date.parse(a.resolvedAt);
  return (!range.from || at >= Date.parse(range.from)) && (!range.to || at < Date.parse(range.to));
}

/**
 * Alerts sent by external systems, firing first, with their source, the
 * resource they map to and their labels. The state is in the URL so a
 * filtered list can be linked; the event stream refreshes it.
 */
export function AlertsTab({ range }: { range: TimeRange }) {
  const [params, setParams] = useSearchParams();
  const rawState = params.get("state") ?? "";
  const state: State = (STATES as readonly string[]).includes(rawState) ? (rawState as State) : "firing";
  const search = params.get("q") ?? "";
  const q = useInfiniteQuery(alertListQuery({ state }));
  const rows = (q.data?.pages.flatMap((p) => p.items) ?? [])
    .filter((a) => matches(a, search) && inRange(a, range))
    .sort((a, b) => Number(!!a.resolvedAt) - Number(!!b.resolvedAt) || Date.parse(b.startedAt) - Date.parse(a.startedAt));

  function set(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  }

  return (
    <>
      <p className="meta">{s.alerts.about}</p>
      <ChipFilter<State>
        label={s.alerts.state}
        chips={STATES.map((x) => ({ value: x, label: s.alerts.states[x] ?? x }))}
        value={state}
        onChange={(v) => set("state", v === "firing" ? "" : v)}
        moreActive={search !== ""}
        more={
          <div className="field">
            <label htmlFor="al-search">{s.alerts.search}</label>
            <input id="al-search" type="search" value={search} onChange={(e) => set("q", e.target.value)} />
          </div>
        }
      />
      {q.isPending && <Spinner />}
      <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
      {q.data && rows.length === 0 && (
        <Empty>
          {s.alerts.empty}{" "}
          <a href={alertsGuide} target="_blank" rel="noreferrer">
            {s.alerts.emptyLink}
          </a>
        </Empty>
      )}
      {rows.length > 0 && (
        <LogList
          label={s.alerts.title}
          columns="7.5em minmax(10em, 1.6fr) 13em minmax(8em, 1fr)"
          expandable
          heads={[s.alerts.heads.started, s.alerts.heads.alert, s.alerts.heads.state, s.alerts.heads.resource]}
        >
          {rows.map((a) => {
            const view = severityView(a.severity);
            const labels = Object.entries(a.labels ?? {});
            return (
              <LogRow
                key={`${a.source}/${a.fingerprint}`}
                cells={[
                  <time key="t" dateTime={a.startedAt} title={formatDateTime(a.startedAt)}>
                    {whenLabel(a.startedAt)}
                  </time>,
                  <>
                    <b>{a.name}</b>
                    {a.message && <span className="meta log-clip"> {a.message}</span>}
                  </>,
                  a.resolvedAt ? (
                    <>
                      <Pill view={{ tone: "neutral", icon: "–", label: s.alerts.states["resolved"]! }} title={view.label} />{" "}
                      <span className="meta" title={formatDateTime(a.resolvedAt)}>
                        {whenLabel(a.resolvedAt)}
                      </span>
                    </>
                  ) : (
                    <>
                      <Pill view={view} /> <span className="meta">{s.alerts.stillFiring}</span>
                    </>
                  ),
                  <>
                    {a.resource ? (
                      <Link to={`/resources/${encodeURIComponent(a.resource)}`}>{a.resource}</Link>
                    ) : (
                      <span className="meta">{s.alerts.unmapped}</span>
                    )}{" "}
                    <Tag>{a.source}</Tag>
                  </>,
                ]}
                expand={
                  a.message || labels.length > 0 ? (
                    <>
                      {a.message && <p>{a.message}</p>}
                      {labels.length > 0 && (
                        <div className="row tight">
                          {labels.map(([k, v]) => (
                            <Tag key={k}>{`${k}=${v}`}</Tag>
                          ))}
                        </div>
                      )}
                    </>
                  ) : undefined
                }
              />
            );
          })}
        </LogList>
      )}
      {q.hasNextPage && (
        <button type="button" className="btn" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
          {s.common.more}
        </button>
      )}
    </>
  );
}
