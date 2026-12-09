import type { FoldedGroup } from "../lib/fold";
import { formatDateTime, formatTime } from "../lib/format";
import { s } from "../strings";
import { TimelineEvents } from "./timeline-list";

/**
 * Folded timeline stories, one line each. A story of several entries opens
 * to show them; a single entry is its own line.
 */
export function GroupedList({ groups }: { groups: readonly FoldedGroup[] }) {
  return (
    <ul className="grouped-list">
      {groups.map((g) => {
        const head = (
          <>
            <time dateTime={g.time} title={formatDateTime(g.time)}>
              {formatTime(g.time)}
            </time>
            <span className={`dot d-${g.tone}`} aria-hidden="true" />
            <span className="title">{g.title}</span>
          </>
        );
        // A single deployment that came from a run still opens, to link to it.
        return (
          <li key={g.key}>
            {g.entries.length > 1 || g.runId ? (
              <details>
                <summary title={s.overview.today.details}>
                  {head}
                  <span className="count">{g.entries.length > 1 ? g.entries.length : ""}</span>
                </summary>
                <TimelineEvents entries={g.entries} showResource />
              </details>
            ) : (
              <div className="line">{head}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
