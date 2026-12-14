import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ResourceDetail, ServiceRoute, ServiceRouteStatus } from "../../api/types";
import { RoutePanel, routeDuration, routeLines, routeSize } from "./route";
import { resourceFixture } from "./test-fixtures";

const route: ServiceRoute = {
  proxy: [
    { path: "api/", upstream: "/api/", bodyLimit: "3m", cookiePath: true, category: "api" },
    { path: "socket.io/", upstream: "/socket.io/", websocket: true, timeout: "75s" },
  ],
  static: { spa: true, notFound: "404.html", immutable: ["assets/", "_astro/"], downloads: [{ path: "download/app.apk", type: "application/vnd.android.package-archive" }] },
  redirects: [{ from: "en/", to: "/", code: 301 }],
  headers: { csp: "default-src 'self'", cspReportOnly: true },
};

const status = (over: Partial<ServiceRouteStatus> = {}): ServiceRouteStatus => ({
  configured: true,
  state: "applied",
  current: true,
  message: "the site is up to date",
  at: "2026-11-10T12:00:00Z",
  operationId: "op-1",
  siteSha256: "c".repeat(64),
  changes: [],
  dropped: [],
  ...over,
});

function detailWith(st: ServiceRouteStatus | null, config: ServiceRoute | undefined = route): ResourceDetail {
  const base = resourceFixture();
  return {
    ...base,
    document: { ...base.document, spec: { ...base.document.spec, config: { unit: "web.service", ...(config ? { route: config } : {}) } } },
    service: { deployedVersion: "", lastDeployment: null, route: st },
  };
}

describe("routeLines", () => {
  it("lists the locations relative to the prefix", () => {
    const groups = routeLines(route);
    expect(groups.map((g) => g.group)).toEqual(["反向代理", "靜態檔案", "轉址", "回應標頭"]);
    expect(groups[0]?.lines[0]).toBe("前綴 + api/ → 服務的 /api/ · 請求內容上限 3 MB · 服務設定的 cookie 路徑改成網址前綴 · 資安流量分類 api");
    expect(groups[0]?.lines[1]).toBe("前綴 + socket.io/ → 服務的 /socket.io/ · 支援 WebSocket · 等待服務回應最多 75 秒");
    expect(groups[2]?.lines).toEqual(["前綴 + en/ → 前綴 + /（301）"]);
    // The CSP is named in words; its full text stays closed.
    expect(groups[3]?.lines[0]).toContain("僅回報模式");
    expect(groups[3]?.detail).toBe("default-src 'self'");
  });

  it("puts sizes and timeouts in words", () => {
    expect(routeSize("512k")).toBe("512 KB");
    expect(routeSize("10")).toBe("10 位元組");
    expect(routeDuration("5m")).toBe("5 分鐘");
    expect(routeDuration("30")).toBe("30 秒");
    expect(routeDuration("1h")).toBe("1 小時");
  });
});

describe("RoutePanel", () => {
  it("shows the last result and the locations", () => {
    render(<RoutePanel detail={detailWith(status())} />);
    expect(screen.getByRole("heading", { name: "路由" })).toBeTruthy();
    expect(screen.getByText("已套用")).toBeTruthy();
    expect(screen.getByText(/前綴 \+ socket.io\/ → 服務的 \/socket.io\//)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "靜態檔案" })).toBeTruthy();
    // Group headings say what a group is; no help paragraph repeats it.
    expect(screen.queryByText(/由 nginx 直接回傳/)).toBeNull();
    expect(screen.getByText("完整內容").closest("details")?.textContent).toContain("default-src 'self'");
    // The site hash is a technical detail of the overview, not of this panel.
    expect(screen.queryByText("c".repeat(64))).toBeNull();
    expect(screen.queryByText(/重新套用路由/)).toBeNull();
  });

  it("lists each change once", () => {
    const change = "update /etc/nginx/sites-available/lcm-ingress.conf";
    render(<RoutePanel detail={detailWith(status({ message: change, changes: [change] }))} />);
    expect(screen.getAllByText(change)).toHaveLength(1);
    expect(screen.getByText("主機上的變更")).toBeTruthy();
  });

  it("shows a refusal with the host's message and how to retry", () => {
    render(<RoutePanel detail={detailWith(status({ state: "refused", message: "service web has no route in host.json", current: false }))} />);
    expect(screen.getByText("被主機拒絕")).toBeTruthy();
    expect(screen.getAllByText("service web has no route in host.json").length).toBeGreaterThan(0);
    expect(screen.getByText("這是先前設定的結果；目前的設定還沒有送出")).toBeTruthy();
    expect(screen.getByText(/重新套用路由/)).toBeTruthy();
  });

  it("lists stored options the site left out", () => {
    const dropped = "services.api: the stored route options no longer fit (no port); the route has its defaults until they are sent again";
    render(<RoutePanel detail={detailWith(status({ dropped: [dropped] }))} />);
    expect(screen.getByText(/因 host.json 變更而略過的設定/)).toBeTruthy();
    expect(screen.getByText(dropped)).toBeTruthy();
  });

  it("renders nothing without a route status", () => {
    const { container } = render(<RoutePanel detail={detailWith(null, undefined)} />);
    expect(container.textContent).toBe("");
  });

  it("explains a section-less route", () => {
    render(<RoutePanel detail={detailWith(status({ state: "" , message: "", at: null, siteSha256: "" }), {})} />);
    expect(screen.getByText("尚未送出")).toBeTruthy();
    expect(screen.getByText(/沒有 route 區段/)).toBeTruthy();
  });
});
