import { describe, expect, it } from "vitest";
import { s } from "../../strings";
import { checkResult } from "./checks";

const check = (over: Partial<Parameters<typeof checkResult>[0]>): Parameters<typeof checkResult>[0] => ({
  type: "heartbeat",
  status: "up",
  message: "{}",
  messageDetail: { code: "", params: {}, message: "{}" },
  lastResult: new Date(Date.now() - 5 * 60_000).toISOString(),
  ...over,
});

describe("checkResult", () => {
  it("says when the last heartbeat arrived instead of the empty body it carried", () => {
    expect(checkResult(check({}))).toBe(s.rd.checks.heartbeatLast(s.relative.minutes(5)));
    expect(checkResult(check({ message: "", messageDetail: { code: "", params: {}, message: "" } }))).toBe(s.rd.checks.heartbeatLast(s.relative.minutes(5)));
  });

  it("keeps the message a heartbeat carries and the text of other checks", () => {
    expect(checkResult(check({ message: "backup ok", messageDetail: { code: "", params: {}, message: "backup ok" } }))).toBe("backup ok");
    expect(checkResult(check({ type: "http", message: "{}", messageDetail: { code: "", params: {}, message: "{}" } }))).toBe("{}");
  });
});
