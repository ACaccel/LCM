import { useQuery } from "@tanstack/react-query";
import { hostComponentsQuery } from "../../../api/queries";
import type { HostComponent, HostFile } from "../../../api/types";
import { Banner } from "../../../components/banner";
import { useToast } from "../../../components/toast";
import { docsUrl } from "../../../lib/docs";
import { s } from "../../../strings";

// The install guide owns the update procedure.
const updateGuide = docsUrl("docs/install.md#rerun-and-check");

/**
 * Files in the given states, with the component they belong to. A component
 * that is not installed is a choice, so its files (all missing) never count.
 */
function files(items: HostComponent[], states: string[]): { component: string; file: HostFile }[] {
  return items
    .filter((c) => c.state !== "not_installed")
    .flatMap((c) => c.files.filter((f) => states.includes(f.state)).map((file) => ({ component: c.name, file })));
}

function FileList({ rows }: { rows: { component: string; file: HostFile }[] }) {
  return (
    <ul>
      {rows.map(({ component, file }) => (
        <li key={file.path}>
          <code>{file.path}</code> ({component}) · {s.hostDrift.states[file.state] ?? file.state}
          {file.detail ? `${s.punct.colon}${file.detail}` : ""}
        </li>
      ))}
    </ul>
  );
}

/**
 * Tells the administrator that the root-owned helper files of the host no
 * longer match this LCM build. It shows nothing when everything matches, a
 * component is not installed, or a file is unreadable: sudoers rules and the
 * security host helper are root-only by design, so an unreadable file is the
 * normal state, not a finding. A failed or empty read shows nothing either:
 * the notice must never be the reason a page looks broken.
 */
export function HostDriftNotice() {
  const q = useQuery(hostComponentsQuery());
  const toast = useToast();
  if (!q.data) return null;
  const drift = files(q.data, ["outdated", "missing"]);
  if (drift.length === 0) return null;
  return (
    <Banner
      tone="warn"
      status={s.rd.banner.needsUpdate}
      actions={
        <button type="button" className="btn sm small" onClick={() => void navigator.clipboard?.writeText(s.hostDrift.command).then(() => toast.success(s.common.copied))}>
          {s.common.copy}
        </button>
      }
    >
      <b>{s.hostDrift.title}</b>
      <FileList rows={drift} />
      <code className="rd-command">{s.hostDrift.command}</code>
      <p className="meta">
        {s.hostDrift.warning}{" "}
        <a href={updateGuide} target="_blank" rel="noreferrer">
          {s.hostDrift.docs}
        </a>
      </p>
    </Banner>
  );
}
