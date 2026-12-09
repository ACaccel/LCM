import { describe, expect, it } from "vitest";
import { s } from "../../strings";
import { mergedStatus } from "./summary";

const labels = (v: ReturnType<typeof mergedStatus>) => v.map((x) => x.label);

describe("mergedStatus", () => {
  it("shows one word when state and health agree", () => {
    expect(labels(mergedStatus({ state: "running", health: "healthy" }))).toEqual([s.state.running]);
  });

  it("shows both when they disagree", () => {
    expect(labels(mergedStatus({ state: "running", health: "degraded" }))).toEqual([s.state.running, s.health.degraded]);
  });

  it("shows the health of a resource LCM only watches", () => {
    expect(labels(mergedStatus({ state: "registered", health: "healthy" }))).toEqual([s.health.healthy]);
    expect(labels(mergedStatus({ state: "registered", health: "unknown" }))).toEqual([s.state.registered]);
  });
});
