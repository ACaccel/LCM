import { describe, expect, it } from "vitest";
import type { ResourceAction } from "../api/types";
import { actionChoices, actionHref, matchesAll, runsDirectly, searchTokens, splitQuery, triggerText } from "./palette";

const offer = (name: string, available = true, kind: ResourceAction["kind"] = "action"): ResourceAction => ({
  name,
  kind,
  available,
  reason: available ? "" : "invalidState",
  reasonMessage: { code: "", params: {}, message: "" },
  risk: "reversible",
  policy: false,
});

describe("palette search", () => {
  it("matches when every word is contained, ignoring case", () => {
    const tokens = searchTokens("  Plei  Serv ");
    expect(tokens).toEqual(["plei", "serv"]);
    expect(matchesAll("pleiades service", tokens)).toBe(true);
    expect(matchesAll("pleiades", tokens)).toBe(false);
    expect(matchesAll("anything", [])).toBe(true);
  });

  it("separates action words from resource words", () => {
    expect(splitQuery("plei")).toEqual({ verbs: [], names: ["plei"] });
    expect(splitQuery("backup plei")).toEqual({ verbs: ["backup"], names: ["plei"] });
    expect(splitQuery("部署 plei")).toEqual({ verbs: ["部署"], names: ["plei"] });
    expect(splitQuery("dep")).toEqual({ verbs: ["dep"], names: [] });
  });

  it("offers only the available actions the words ask for", () => {
    const detail = { name: "web", actions: [offer("deploy"), offer("backup"), offer("restart", false), offer("reboot", true, "operation")] };
    expect(actionChoices(detail, []).map((c) => c.action)).toEqual(["deploy", "backup"]);
    expect(actionChoices(detail, ["back"]).map((c) => c.action)).toEqual(["backup"]);
    expect(actionChoices(detail, ["restart"])).toEqual([]);
  });

  it("runs only backup directly and sends the rest to the confirmation on the resource page", () => {
    expect(runsDirectly("backup")).toBe(true);
    expect(runsDirectly("deploy")).toBe(false);
    expect(actionHref("my app", "deploy")).toBe("/resources/my%20app/overview?action=deploy");
  });

  it("describes triggers in plain words", () => {
    expect(triggerText([{ id: "t", type: "trigger.git", props: {} }])).toBe("Git 推送時");
    expect(triggerText([{ id: "t", type: "trigger.custom", props: {} }])).toBe("trigger.custom");
    expect(triggerText([])).toBe("沒有 trigger");
  });
});
