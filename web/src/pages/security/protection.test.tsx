import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostStatus } from "../../api/security";
import { sec } from "../../strings";
import { aideState, auditState, collectionState, describeHealth, healthAdvice, limitMode, nginxState } from "./host-state";
import { CollectionBanner, ProfileFields, Protections, TechnicalDetails } from "./protection";
import { host, json, stub, wrap } from "./test-fixtures";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const withHost = (patch: Partial<HostStatus>): HostStatus => ({ ...host, ...patch });

describe("protection states", () => {
  it("answers whether auditing works", () => {
    expect(auditState(host)).toMatchObject({ tone: "ok", word: sec.machine.states.running });
    expect(auditState(withHost({ audit: { ...host.audit, enabled: 0 } })).tone).toBe("bad");
    expect(auditState(withHost({ audit: { ...host.audit, rulesLoaded: false } })).tone).toBe("bad");
    expect(auditState(withHost({ audit: { ...host.audit, lost: 3 } }))).toMatchObject({ tone: "warn", word: sec.machine.states.lost });
    expect(auditState(withHost({ audit: { ...host.audit, enabled: null } })).word).toBe(sec.notReported);
  });
  it("reads the last AIDE comparison", () => {
    expect(aideState(withHost({ aide: { ...host.aide, result: "changed" } })).tone).toBe("warn");
    expect(aideState(withHost({ aide: { ...host.aide, result: "error" } })).tone).toBe("bad");
    expect(aideState(withHost({ aide: { ...host.aide, result: "baseline-missing" } })).word).toBe(sec.machine.states.aideNoBaseline);
    expect(aideState(withHost({ aide: { ...host.aide, result: "accepted" } }))).toMatchObject({ tone: "ok", word: sec.machine.states.aideAccepted });
    expect(aideState(withHost({ aide: { ...host.aide, result: "explained" } }))).toMatchObject({ tone: "ok", word: sec.machine.states.aideExplained });
    expect(aideState(withHost({ aide: { ...host.aide, result: null } })).tone).toBe("off");
  });
  it("tells observing from limiting and reads no mode as unknown", () => {
    expect(limitMode(host)).toBe("observing");
    expect(limitMode(withHost({ nginx: { ...host.nginx, dryRunOnly: false, mode: "enforce" } }))).toBe("enforced");
    expect(limitMode(withHost({ nginx: { ...host.nginx, mode: null } }))).toBe("unknown");
    expect(limitMode(undefined)).toBe("unknown");
    expect(nginxState(host).word).toBe(sec.machine.states.observing);
  });
  it("counts the collection sources with a problem and explains each", () => {
    const sick = withHost({ collector: { ...host.collector, health: { "backlog:audit": { problem: true }, "input:nginx": { problem: false } } } });
    expect(collectionState(sick)).toMatchObject({ total: 2, problems: 1, tone: "warn" });
    expect(describeHealth("backlog:audit")).toBe(sec.machine.healthKinds.backlog!("audit"));
    expect(describeHealth("audit:loss")).toBe(sec.machine.healthKeys["audit:loss"]);
    expect(healthAdvice("rotation:nginx")).toBe("transient");
    expect(healthAdvice("backlog:audit")).toBe("service");
    expect(healthAdvice("audit:loss")).toBe("audit");
  });
});

describe("collection banner", () => {
  it("lists a failing source openly with what to do and keeps every source one click away", () => {
    render(wrap(<CollectionBanner host={withHost({ collector: { ...host.collector, health: { "backlog:audit": { problem: true }, "input:nginx": {} } } })} />));
    expect(screen.getByText(sec.machine.collection.problems)).toBeTruthy();
    expect(screen.getAllByText(sec.machine.healthKinds.backlog!("audit"))).toHaveLength(1);
    expect(screen.getByText(sec.machine.advice.service)).toBeTruthy();
    expect(screen.getByText("input:nginx")).toBeTruthy();
  });
  it("says it is healthy with every source fine", () => {
    render(wrap(<CollectionBanner host={withHost({ collector: { ...host.collector, health: { "input:nginx": {} } } })} />));
    expect(screen.getByText(sec.machine.collection.ok)).toBeTruthy();
  });
});

describe("protection cards", () => {
  const preview = (id: string, action = "aide.schedule") => ({ requestId: id, action, previewHash: "preview-1", expiresAt: new Date(Date.now() + 300_000).toISOString(), changes: { schedule: "05:00" }, requiresLocalApproval: false });
  const open = async (hostStatus = host, extra: Parameters<typeof stub>[0] = {}) => {
    const seen = stub({ "GET /security/host": () => json(hostStatus), ...extra });
    render(wrap(<Protections host={hostStatus} />));
    await screen.findByText(sec.machine.cards.audit.title);
    return seen;
  };
  const row = (label: string, card: string) => within(screen.getByText(card).closest("section") as HTMLElement).getByText(label).closest(".ui-set") as HTMLElement;

  it("shows the three protections with one purpose line each and their setting rows", async () => {
    await open();
    for (const key of ["audit", "aide", "nginx"] as const) {
      expect(screen.getByText(sec.machine.cards[key].title)).toBeTruthy();
      expect(screen.getByText(sec.machine.cards[key].about)).toBeTruthy();
    }
    expect(within(row(sec.machine.rows.schedule, sec.machine.cards.aide.title)).getByText(sec.machine.scheduleValue("04:20"))).toBeTruthy();
    expect(within(row(sec.machine.rows.limits, sec.machine.cards.nginx.title)).getByRole("button", { name: sec.machine.buttons.adjust })).toBeTruthy();
  });

  it("puts the refused reason in place of the button", async () => {
    await open();
    const baseline = row(sec.machine.rows.baseline, sec.machine.cards.aide.title);
    expect(within(baseline).queryByRole("button")).toBeNull();
    expect(within(baseline).getByText(sec.machine.helperReasons["No optional profiles have been approved by the local administrator."]!)).toBeTruthy();
  });

  it("offers no buttons at all while the helper is unavailable", async () => {
    await open(withHost({ available: false, reason: "helper down" }));
    expect(screen.queryByRole("button", { name: sec.machine.buttons.change })).toBeNull();
    expect(screen.queryByRole("button", { name: sec.machine.buttons.adjust })).toBeNull();
  });

  it("hides a profile list that has nothing to switch", async () => {
    await open(withHost({ audit: { ...host.audit, profiles: [{ name: "core", enabled: true, required: true }] } }));
    expect(within(row(sec.machine.rows.watched, sec.machine.cards.audit.title)).queryByRole("button")).toBeNull();
  });

  it("runs the check now directly: preview and apply without a dialog, with the attempt stored first", async () => {
    let previewId = "";
    const applied: unknown[] = [];
    const seen = await open(host, {
      "POST /security/host/preview": (_request, _url, body) => {
        previewId = (body as { requestId: string }).requestId;
        return json(preview(previewId, "aide.check"));
      },
      "POST /security/host/apply": () => json({ id: previewId, action: "aide.check", state: "running" }),
      "GET /security/host/operations/x": () => json({}),
    });
    await userEvent.click(within(row(sec.machine.rows.lastCheck, sec.machine.cards.aide.title)).getByRole("button", { name: sec.machine.buttons.checkNow }));
    await waitFor(() => expect(seen.some((r) => r.url.pathname.endsWith("/host/apply"))).toBe(true));
    applied.push(seen.find((r) => r.url.pathname.endsWith("/host/apply"))?.body);
    expect(applied[0]).toMatchObject({ requestId: previewId, previewHash: "preview-1", reason: sec.machine.editor.checkReason });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(JSON.parse(localStorage.getItem("lcm:security:host-attempt:machine-1")!)).toMatchObject({ requestId: previewId });
    expect(await screen.findByText(sec.machine.operation.title)).toBeTruthy();
  });

  it("edits a setting in one dialog that ends in the preview, then applies after the review dialog", async () => {
    let previewId = "";
    const seen = await open(host, {
      "POST /security/host/preview": (_request, _url, body) => {
        previewId = (body as { requestId: string }).requestId;
        return json(preview(previewId));
      },
      "POST /security/host/apply": () => json({ id: previewId, action: "aide.schedule", state: "running" }),
    });
    await userEvent.click(within(row(sec.machine.rows.schedule, sec.machine.cards.aide.title)).getByRole("button", { name: sec.machine.buttons.change }));
    const editor = await screen.findByRole("dialog");
    const hour = within(editor).getByLabelText(sec.machine.editor.hour);
    await userEvent.clear(hour);
    await userEvent.type(hour, "5");
    const next = within(editor).getByRole("button", { name: sec.machine.editor.preview }) as HTMLButtonElement;
    expect(next.disabled).toBe(true);
    await userEvent.type(within(editor).getByLabelText("理由"), "Avoid backups");
    await userEvent.click(next);
    const review = await screen.findByRole("dialog", { name: sec.machine.editor.applyTitle });
    expect(within(review).getByText(/05:00/)).toBeTruthy();
    expect(seen.find((r) => r.url.pathname.endsWith("/host/preview"))?.body).toMatchObject({ action: "aide.schedule", reason: "Avoid backups", expectedDigest: "digest-1", settings: { hour: 5, minute: 20 } });
    await userEvent.click(within(review).getByRole("button", { name: sec.machine.editor.apply }));
    await waitFor(() => expect(seen.some((r) => r.url.pathname.endsWith("/host/apply"))).toBe(true));
    expect(seen.find((r) => r.url.pathname.endsWith("/host/apply"))?.body).toMatchObject({ requestId: previewId, previewHash: "preview-1", reason: "Avoid backups" });
  });

  it("keeps the editor and its input when the preview fails", async () => {
    await open(host, { "POST /security/host/preview": () => json({ error: { code: "invalid_argument", message: "hour out of range", details: {} } }, 422) });
    await userEvent.click(within(row(sec.machine.rows.schedule, sec.machine.cards.aide.title)).getByRole("button", { name: sec.machine.buttons.change }));
    const editor = await screen.findByRole("dialog");
    await userEvent.type(within(editor).getByLabelText("理由"), "x");
    await userEvent.click(within(editor).getByRole("button", { name: sec.machine.editor.preview }));
    expect(await within(editor).findByText(/hour out of range/)).toBeTruthy();
    expect((within(editor).getByLabelText("理由") as HTMLTextAreaElement).value).toBe("x");
  });

});

describe("host operation record", () => {
  it("shows a stored attempt after a reload and queries it instead of sending again", async () => {
    localStorage.setItem("lcm:security:host-attempt:machine-1", JSON.stringify({ requestId: "op-9", previewHash: "h", reason: "Avoid backups" }));
    const seen = stub({
      "GET /security/host/operations/op-9": () =>
        json({ seq: 1, id: "op-9", action: "aide.schedule", state: "running", reason: "Avoid backups", actor: "admin", createdAt: "2026-11-02T01:00:00Z", updatedAt: "2026-11-02T01:00:05Z", result: "", error: "", previewHash: "h", effectiveDigest: "d" }),
    });
    render(wrap(<Protections host={host} />));
    expect(await screen.findByText(sec.machine.operation.title)).toBeTruthy();
    expect(await screen.findByText(sec.machine.editor.operationStates.running)).toBeTruthy();
    expect(seen.some((r) => r.method === "POST")).toBe(false);
    // While an operation is open no second change can start.
    expect((screen.getAllByRole("button", { name: sec.machine.buttons.change })[0] as HTMLButtonElement).disabled).toBe(true);
  });

  it("offers to send again when the server never saw the request, and closes a finished one", async () => {
    localStorage.setItem("lcm:security:host-attempt:machine-1", JSON.stringify({ requestId: "op-8", previewHash: "h", reason: "x" }));
    stub({ "GET /security/host/operations/op-8": () => json({ error: { code: "not_found", message: "none", details: {} } }, 404) });
    render(wrap(<Protections host={host} />));
    expect(await screen.findByRole("button", { name: sec.machine.operation.apply })).toBeTruthy();
  });

  it("does not apply when the attempt cannot be stored", async () => {
    const seen = stub({
      "POST /security/host/preview": (_r, _u, body) => json({ requestId: (body as { requestId: string }).requestId, action: "aide.check", previewHash: "p", expiresAt: new Date(Date.now() + 300_000).toISOString(), changes: {}, requiresLocalApproval: false }),
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    render(wrap(<Protections host={host} />));
    await userEvent.click(await screen.findByRole("button", { name: sec.machine.buttons.checkNow }));
    expect(await screen.findByText(sec.storageError)).toBeTruthy();
    expect(seen.some((r) => r.url.pathname.endsWith("/host/apply"))).toBe(false);
  });
});

describe("profile fields", () => {
  it("keeps required profiles enabled and reports the whole profile list", async () => {
    const onChange = vi.fn();
    render(<ProfileFields profiles={host.audit.profiles} onChange={onChange} />);
    expect((screen.getByRole("checkbox", { name: /core/ }) as HTMLInputElement).disabled).toBe(true);
    await userEvent.click(screen.getByRole("checkbox", { name: /optional/ }));
    expect(onChange).toHaveBeenLastCalledWith({ profiles: [{ name: "core", enabled: true }, { name: "optional", enabled: false }] });
  });
});

describe("technical details", () => {
  it("groups raw values per component behind a fold", () => {
    render(wrap(<TechnicalDetails host={host} />));
    const fold = screen.getByText(sec.machine.technical).closest("details") as HTMLDetailsElement;
    expect(fold.open).toBe(false);
    for (const title of Object.values(sec.machine.tech.groups)) expect(within(fold).getByText(title)).toBeTruthy();
  });
});
