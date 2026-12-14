import { describe, expect, it } from "vitest";
import type { components } from "../api/schema";
import { destinationKey, isNotifyNode, policyNotifications } from "./policy-notifications";

type Doc = components["schemas"]["PolicyDocument"];
const doc = (nodes: Doc["spec"]["nodes"], params: Record<string, unknown> = {}): Doc => ({
  apiVersion: "lcm/v2",
  kind: "Policy",
  metadata: { name: "p" },
  spec: { params, nodes },
});

describe("policy notifications", () => {
  it("finds notify steps and what feeds them", () => {
    const found = policyNotifications(
      doc([
        { id: "push", type: "trigger.git", next: { out: ["deploy"] } },
        { id: "deploy", type: "lifecycle.deploy", next: { out: ["done"], error: ["failed"] } },
        { id: "done", type: "notify", props: { target: "discord", urlSecret: "ops-hook" } },
        { id: "failed", type: "notify", props: { target: "discord", urlSecret: "ops-hook" } },
        { id: "first", type: "notify", props: { target: "konata", url: "http://127.0.0.1:4100/x" } },
      ]),
    ).steps;
    expect(found.map((step) => step.id)).toEqual(["done", "failed", "first"]);
    expect(found[0]?.when).toEqual([{ step: "deploy", trigger: false, port: "out" }]);
    expect(found[1]?.when).toEqual([{ step: "deploy", trigger: false, port: "error" }]);
    expect(found[2]?.when).toEqual([]);
  });

  it("marks a step fed by a trigger", () => {
    const [step] = policyNotifications(doc([{ id: "t", type: "trigger.cron", next: { out: ["n"] } }, { id: "n", type: "notify", props: { target: "ntfy", urlSecret: "s" } }])).steps;
    expect(step?.when).toEqual([{ step: "t", trigger: true, port: "out" }]);
  });

  it("takes values of the document's own parameters and never returns a URL", () => {
    const [step] = policyNotifications(
      doc([{ id: "n", type: "notify", props: { target: "{{ params.notifyTarget }}", urlSecret: "{{ params.notifySecret }}", url: "{{ params.notifyUrl }}" } }], {
        notifyTarget: "discord",
        notifySecret: "team-discord",
        notifyUrl: "",
      }),
    ).steps;
    expect(step?.destination).toEqual({ target: "discord", secret: "team-discord", configured: true, systemFallback: false });
  });

  it("reads an optional step without any destination as not configured", () => {
    const [step] = policyNotifications(doc([{ id: "n", type: "notify", props: { target: "{{ params.t }}", urlSecret: "{{ params.s }}", url: "{{ params.u }}", optional: true } }], { t: "discord", s: "", u: "" })).steps;
    expect(step?.destination.configured).toBe(false);
  });

  it("counts a computed destination as configured because it may send", () => {
    const [step] = policyNotifications(doc([{ id: "n", type: "notify", props: { target: "discord", urlSecret: "{{ nodes.x.secret }}" } }])).steps;
    expect(step?.destination).toMatchObject({ configured: true, secret: "" });
  });

  it("counts the system target as configured without an address", () => {
    const [step] = policyNotifications(doc([{ id: "n", type: "notify", props: { target: "system", title: "failed" } }])).steps;
    expect(step?.destination).toEqual({ target: "system", secret: "", configured: true, systemFallback: false });
  });

  it("recognizes a target that falls back to the system channels", () => {
    const [step] = policyNotifications(
      doc([{ id: "n", type: "notify", props: { target: "{{ params.notifySecret == '' ? 'system' : 'discord' }}", urlSecret: "{{ params.notifySecret }}" } }], { notifySecret: "" }),
    ).steps;
    expect(step?.destination).toMatchObject({ target: "", systemFallback: true });
  });

  it("returns no steps for a policy without notify nodes and folds equal destinations", () => {
    expect(policyNotifications(doc([{ id: "a", type: "flow.if" }])).steps).toEqual([]);
    expect(isNotifyNode({ id: "x", type: "notify.other" })).toBe(true);
    expect(isNotifyNode({ id: "x", type: "notification" })).toBe(false);
    expect(destinationKey({ target: "discord", secret: "a", configured: true, systemFallback: false })).toBe(destinationKey({ target: "discord", secret: "a", configured: true, systemFallback: false }));
  });
});
