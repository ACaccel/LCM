import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { resourceGrantsQuery, readServiceOutput } from "../../api/queries";
import type { ResourceDetail, ServiceOutput } from "../../api/types";
import { Card } from "../../components/card";
import { Segmented } from "../../components/filter-chips";
import { useToast } from "../../components/toast";
import { ErrorBox } from "../../components/ui";
import { formatAbsolute } from "../../lib/time";
import { translate } from "../../lib/messages";
import { s } from "../../strings";
import { CommandLine } from "./grants";

const LINE_CHOICES = [100, 200, 500] as const;
type LineChoice = (typeof LINE_CHOICES)[number];

/** The address of the block, for links that lead to it. */
export const OUTPUT_ANCHOR = "service-output";

/**
 * Whether the service's runtime has output LCM can read: journal units,
 * containers and managed services that run a process. Commands and external
 * services have none, so the block is not shown for them.
 */
export function hasOutput(detail: ResourceDetail): boolean {
  if (detail.type !== "service" || detail.phase === "unmanaged") return false;
  switch (detail.adapter) {
    case "systemd":
    case "docker":
    case "compose":
      return true;
    case "managed": {
      const config = detail.document.spec.config ?? {};
      const instances = config["instances"];
      return (typeof config["start"] === "string" && config["start"] !== "") || (typeof instances === "object" && instances !== null && Object.keys(instances).length > 0);
    }
  }
  return false;
}

function downloadText(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/** A file name stamp such as 20261101-120000, in local time. */
function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/**
 * The text a service printed itself, read on demand: the last 100, 200 or 500
 * lines of its journal or container logs, shown as the server sent them. A
 * read is a button press and its answer is kept in this component only, never
 * in the query cache. While the host does not grant the read, the block says
 * why and shows the command root runs.
 */
export function ServiceOutputCard({ detail, selector }: { detail: ResourceDetail; selector: string }) {
  const toast = useToast();
  const location = useLocation();
  const [lines, setLines] = useState<LineChoice>(200);
  const [instance, setInstance] = useState("");
  const [result, setResult] = useState<{ output: ServiceOutput; at: string } | null>(null);
  const viewer = useRef<HTMLPreElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const grants = useQuery(resourceGrantsQuery(selector));
  const item = grants.data?.items.find((i) => i.key === "output");
  const blocked = item !== undefined && item.state !== "granted" && item.state !== "notRequired";
  const command = blocked && item.command ? grants.data?.commands.find((c) => c.id === item.command) : undefined;
  const instances = (detail.service?.instances ?? []).map((i) => i.name);

  const read = useMutation({
    mutationFn: () => readServiceOutput(selector, lines, instance),
    onSuccess: (output) => setResult({ output, at: new Date().toISOString() }),
  });

  // The newest lines are at the bottom, which is where a fresh read starts.
  useEffect(() => {
    const el = viewer.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [result]);
  useEffect(() => {
    if (location.hash === `#${OUTPUT_ANCHOR}`) card.current?.scrollIntoView?.({ block: "start" });
  }, [location.hash]);

  const text = result ? result.output.lines.join("\n") : "";
  const copy = () => void navigator.clipboard?.writeText(text).then(() => toast.success(s.common.copied));
  const download = () => result && downloadText(`${detail.name}-output-${stamp(new Date(result.at))}.log`, text);

  return (
    <div id={OUTPUT_ANCHOR} ref={card}>
      <Card title={s.rd.output.title} note={s.rd.output.note}>
        <div className="rd-output-body">
          <p className="muted small">{s.rd.output.unfiltered}</p>
          {blocked && (
            <div className="rd-output-body tight">
              <p>{s.rd.output.needGrant}</p>
              {item.detail && <p className="muted small">{translate(item.detail)}</p>}
              {command && (
                <>
                  <p className="muted small">{s.rd.output.needGrantRun}</p>
                  <CommandLine text={command.line} />
                </>
              )}
              <p className="small">
                <Link to={`/resources/${encodeURIComponent(selector)}/config`}>{s.rd.output.toConfig}</Link>
              </p>
            </div>
          )}
          <div className="rd-toolbar">
            <Segmented label={s.rd.output.lines} options={LINE_CHOICES.map((n) => ({ value: String(n), label: String(n) }))} value={String(lines)} onChange={(v) => setLines(Number(v) as LineChoice)} />
            {instances.length > 0 && (
              <label className="rd-output-pick small">
                {s.rd.output.instance}
                <select value={instance} onChange={(e) => setInstance(e.target.value)}>
                  <option value="">{s.rd.output.allInstances}</option>
                  {instances.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <button type="button" className="btn primary" disabled={blocked || read.isPending} onClick={() => read.mutate()}>
              {read.isPending ? s.rd.output.reading : result ? s.rd.output.refresh : s.rd.output.read(lines)}
            </button>
          </div>
          <ErrorBox error={read.error} />
          {result ? (
            <div className="rd-output-body tight">
              <div className="rd-toolbar muted small">
                <span>{s.rd.output.source[result.output.source]}</span>
                <span>{s.rd.output.count(result.output.lines.length)}</span>
                <span>{s.rd.output.readAt(formatAbsolute(result.at))}</span>
                <span className="rd-output-gap" />
                <button type="button" className="btn small" onClick={copy} disabled={text === ""}>
                  {s.rd.output.copy}
                </button>
                <button type="button" className="btn small" onClick={download} disabled={text === ""}>
                  {s.rd.output.download}
                </button>
              </div>
              {result.output.truncated && <p className="muted small">{s.rd.output.truncated}</p>}
              <pre ref={viewer} className="rd-output" role="log" aria-label={s.rd.output.viewer} tabIndex={0}>
                {text === "" ? s.rd.output.empty : text}
              </pre>
            </div>
          ) : (
            !blocked && !read.isPending && <p className="muted small">{s.rd.output.initial}</p>
          )}
        </div>
      </Card>
    </div>
  );
}
