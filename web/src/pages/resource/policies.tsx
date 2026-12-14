import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { resourcePoliciesQuery } from "../../api/queries";
import type { PolicyRelation, ResourceDetail } from "../../api/types";
import { ManagedBadges } from "../../components/badges";
import { Async, Empty, Tag } from "../../components/ui";
import { actionLabel } from "../../lib/actions";
import { s } from "../../strings";
import { TemplateDialog } from "../template-dialog";

function relationText(r: PolicyRelation): string {
  if (r.kind === "dynamic") return s.resourcePolicies.relation.dynamic;
  if (r.kind === "watches") return s.resourcePolicies.relation.watches;
  return s.resourcePolicies.relation.acts(r.types.map((t) => (t.startsWith("lifecycle.") ? actionLabel(t.slice("lifecycle.".length)) : t)).join(s.punct.list));
}

/** Deployed policies that act on the resource or listen to it. Templates target services only. */
export function PoliciesTab({ detail }: { detail: ResourceDetail }) {
  const q = useQuery(resourcePoliciesQuery(detail.name));
  const [applying, setApplying] = useState(false);
  return (
    <Async q={q}>
      {(policies) => {
        const matched = policies.flatMap((p) => (p.relation ? [{ policy: p, relation: p.relation }] : []));
        const canApply = detail.type === "service" && detail.phase === "managed";
        return (
          <div className="stack">
            {canApply && (
              <div>
                <button type="button" className="btn primary" onClick={() => setApplying(true)}>
                  {s.resourcePolicies.applyTemplate}
                </button>
              </div>
            )}
            {applying && <TemplateDialog resource={detail.name} onClose={() => setApplying(false)} />}
            {matched.length === 0 ? (
              <Empty>{s.resourcePolicies.empty}</Empty>
            ) : (
              <ul className="plain-list panel">
                {matched.map(({ policy: p, relation }) => (
                  <li key={p.name} className="list-item divided policy-row">
                    <Link to={`/automation/policies/${encodeURIComponent(p.name)}`}>{p.name}</Link>
                    <Tag>{p.paused ? s.policies.paused : s.policies.deployed}</Tag>
                    <ManagedBadges managedBy={p.managedBy} hideGui />
                    <span className="meta">{relationText(relation)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      }}
    </Async>
  );
}
