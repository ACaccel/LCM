import { describe, expect, it } from "vitest";

import { incidentExplainedBy, incidentKind } from "./incident-drawer";

const incident = (source: string, fingerprint: string, code = "", summary = "") =>
  ({ source, fingerprint, summary, title: { code, message: "", params: {} } }) as unknown as Parameters<typeof incidentExplainedBy>[0];

describe("incidentExplainedBy", () => {
  it("names what accounts for an audited change", () => {
    expect(incidentExplainedBy(incident("auditd", "change:deploy:lcm"))).toBe("helper");
    expect(incidentExplainedBy(incident("auditd", "change:sudoers:recorded"))).toBe("records");
    expect(incidentExplainedBy(incident("auditd", "change:cron", "", "Sensitive change: category=cron, origin=package, loginUid=unset"))).toBe("package");
    expect(incidentExplainedBy(incident("auditd", "change:ssh", "", "Sensitive change: category=ssh, origin=other, loginUid=1000"))).toBe("nothing");
    expect(incidentExplainedBy(incident("auditd", "change:probe"))).toBeNull();
  });

  it("names what accounts for an integrity difference", () => {
    expect(incidentExplainedBy(incident("aide", "accepted", "security.aideAccepted"))).toBe("recordsAndPackages");
    expect(incidentExplainedBy(incident("aide", "integrity", "security.aideChanged"))).toBe("nothing");
    expect(incidentExplainedBy(incident("aide", "integrity", "security.aideError"))).toBeNull();
    expect(incidentExplainedBy(incident("nginx", "errors:web"))).toBeNull();
  });

  it("tells a recorded change from the deploy helper's and from any other", () => {
    expect(incidentKind(incident("auditd", "change:deploy:recorded"))).toBe("auditRecorded");
    expect(incidentKind(incident("auditd", "change:deploy:lcm"))).toBe("auditLcm");
    expect(incidentKind(incident("auditd", "change:deploy"))).toBe("auditChange");
  });
});
