import { describe, expect, it } from "vitest";
import { translate, translateAll } from "./messages";

describe("server messages", () => {
  it("translates by code and keeps the server's values", () => {
    expect(translate({ code: "health.threshold", params: { metric: "disk", target: "/var" }, message: "disk:/var" })).toBe("磁碟 /var 使用率超過門檻");
    expect(translate({ code: "health.checkDown", params: { check: "http" }, message: "check http is down" })).toBe("檢查 http 失敗");
    expect(translate({ code: "step.restart", params: { runtime: "systemd", name: "app.service", scope: "user" }, message: "restart …" })).toBe(
      "重啟 systemd unit app.service（使用者 scope）",
    );
    expect(
      translate({ code: "timeline.lifecycle", params: { previous: "stopped", state: "running", action: "start" }, message: "stopped -> running (start)" }),
    ).toBe("已停止 → 執行中（啟動）");
    expect(translate({ code: "timeline.action", params: { action: "deploy", outcome: "succeeded", job: "", version: "abc" }, message: "deploy succeeded at abc" })).toBe(
      "部署成功，版本 abc",
    );
  });

  it("shows only the new health when the previous one is unknown", () => {
    expect(translate({ code: "timeline.health", params: { previous: "unknown", health: "healthy" }, message: "unknown -> healthy" })).toBe("健康狀態：健康");
    expect(translate({ code: "timeline.health", params: { previous: "healthy", health: "down" }, message: "healthy -> down" })).toMatch(/^健康狀態：.+ → .+$/);
  });

  it("translates the deploy helper steps of managed services", () => {
    expect(translate({ code: "step.stop", params: { runtime: "managed", name: "web", scope: "" }, message: "stop …" })).toBe(
      "停止 managed 服務 web（透過 deploy helper）",
    );
    expect(
      translate({ code: "step.helperActivate", params: { service: "web", start: "server.mjs", migrate: "node migrate.mjs" }, message: "run …" }),
    ).toBe("執行 migration node migrate.mjs，再將 web 切換到新 release，以 server.mjs 重啟");
    expect(translate({ code: "step.helperActivate", params: { service: "web", start: "server.mjs", migrate: "" }, message: "switch …" })).toBe(
      "將 web 切換到新 release，以 server.mjs 重啟",
    );
    expect(
      translate({
        code: "step.helperActivate",
        params: { service: "web", start: "server.mjs", migrate: "", publish: "client/dist", target: "/opt/web/www" },
        message: "publish …",
      }),
    ).toBe("把新 release 的 client/dist 發布到 /opt/web/www，再將 web 切換到新 release，以 server.mjs 重啟");
    expect(translate({ code: "step.helperPublish", params: { service: "site", publish: ".", target: "/opt/site/www" }, message: "publish …" })).toBe(
      "把新 release 的 . 發布到 /opt/site/www，並將 site 切換到新 release；這個服務不執行程序",
    );
    expect(
      translate({
        code: "step.helperActivatePrevious",
        params: { service: "site", release: "r1", commit: "abc", publish: ".", static: "true" },
        message: "publish …",
      }),
    ).toBe("重新發布 site 已安裝的 release r1（commit abc）的靜態內容並切回該 release");
  });

  it("labels enumerated parameters it knows and shows unknown ones as they are", () => {
    expect(translate({ code: "operation.state", params: { state: "observing" }, message: "observing" })).toBe("觀測中");
    expect(translate({ code: "operation.state", params: { state: "brand-new" }, message: "brand-new" })).toBe("brand-new");
  });

  it("falls back to the server's English text for free-form text and unknown codes", () => {
    expect(translate({ code: "", params: {}, message: "free text" })).toBe("free text");
    expect(translate({ code: "health.fromTheFuture", params: {}, message: "a newer reason" })).toBe("a newer reason");
  });

  it("joins several messages, or says none", () => {
    expect(translateAll([])).toBe("無");
    expect(
      translateAll([
        { code: "health.stale", params: {}, message: "observations missing or stale" },
        { code: "", params: {}, message: "other" },
      ]),
    ).toBe("觀測資料過期或缺少；other");
  });
});
