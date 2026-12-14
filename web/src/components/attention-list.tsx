import { useState } from "react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import type { AttentionItem } from "../api/types";
import { formatDateTime, formatTime } from "../lib/format";
import { translate } from "../lib/messages";
import { s } from "../strings";
import { Tag } from "./ui";

/**
 * What needs the operator, one line per item: what happened, where and
 * since when, with a link to the page that handles it and the item's own
 * quick actions. The first `limit` items show; the rest wait behind a button.
 */
export function AttentionList({
  items,
  href,
  actions,
  where,
  limit = 5,
}: {
  items: readonly AttentionItem[];
  href: (item: AttentionItem) => string;
  actions?: (item: AttentionItem) => ReactNode;
  /** Where the item happened when that is not obvious, such as the machine when there are several. */
  where?: (item: AttentionItem) => string | undefined;
  limit?: number;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, limit);
  const hidden = items.length - shown.length;
  const t = s.overview.attention;
  return (
    <>
      <ul className="attention-list" aria-label={t.title}>
        {shown.map((item) => {
          const detail = item.detail.message ? translate(item.detail) : "";
          const place = where?.(item);
          return (
            <li key={item.id} className={`attention-item sev-${item.severity}`}>
              <span className={`dot d-${item.severity === "critical" ? "bad" : "warn"}`} aria-hidden="true" />
              <div className="body">
                <div className="title">
                  <b>{t.severities[item.severity === "critical" ? "critical" : "warning"]}</b> {translate(item.title)} <Tag>{t.kinds[item.kind] ?? item.kind}</Tag>
                </div>
                <div className="meta">
                  {place && <span className="where">{place}</span>}
                  <time dateTime={item.since} title={formatDateTime(item.since)}>
                    {formatTime(item.since)}
                  </time>
                  {item.count > 1 && <span>{t.times(item.count)}</span>}
                  {detail && (
                    <span className="detail" title={detail}>
                      {detail}
                    </span>
                  )}
                </div>
              </div>
              <div className="actions">
                <Link className="btn small" to={href(item)}>
                  {t.view}
                </Link>
                {actions?.(item)}
              </div>
            </li>
          );
        })}
      </ul>
      {(hidden > 0 || all) && items.length > limit && (
        <button type="button" className="btn link" onClick={() => setAll(!all)} aria-expanded={all}>
          {all ? t.less : t.more(hidden)}
        </button>
      )}
    </>
  );
}
