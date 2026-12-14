import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OnboardingPlan } from "../api/types";
import { ToastProvider } from "../components/toast";
import { AddResourceDialog } from "./add-resource";
import { jsonResponse } from "./resource/test-fixtures";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const LINE = "sudo bin/lcm host allow blog --port 8080 --runtime systemd";

const plan = (over: Partial<OnboardingPlan> = {}): OnboardingPlan => ({
  documents: [{ kind: "managed", name: "blog", yaml: "apiVersion: lcm/v2\nkind: Resource\nmetadata:\n  name: blog\n" }],
  validation: { valid: true, issues: [], warnings: [] },
  host: { readable: true },
  items: [
    { key: "monitor", state: "notRequired", via: "none" },
    { key: "run", state: "waiting", via: "hostAllow", command: "allow" },
  ],
  commands: [{ id: "allow", line: LINE, items: ["run"], changes: [], existing: false }],
  ...over,
});

interface Call {
  method: string;
  path: string;
  body: string;
}

function setup(answer: OnboardingPlan, route?: (path: string, method: string) => Response | undefined) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (req: Request) => {
    const path = decodeURIComponent(new URL(req.url).pathname);
    calls.push({ method: req.method, path, body: await req.text() });
    const routed = route?.(path, req.method);
    if (routed) return routed;
    if (path.endsWith("/onboarding/plan")) return jsonResponse(answer);
    if (path.endsWith("/resources") && req.method === "POST") return jsonResponse({ name: "blog" }, 201);
    return jsonResponse({ items: [], nextCursor: null });
  });
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}>
      <ToastProvider>
        <MemoryRouter initialEntries={["/resources"]}>
          <Routes>
            <Route path="/resources" element={<AddResourceDialog onClose={onClose} />} />
            <Route path="/resources/:name" element={<p>detail page</p>} />
            <Route path="/resources/:name/config" element={<p>config tab</p>} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { calls, onClose };
}

const next = () => userEvent.click(screen.getByRole("button", { name: "下一步" }));

async function fillManaged() {
  await next();
  await userEvent.type(screen.getByLabelText("名稱"), "blog");
  await userEvent.type(screen.getByLabelText("Git 網址"), "https://git.example/blog.git");
  await userEvent.type(screen.getByLabelText("建置指令"), "make");
  await userEvent.type(screen.getByLabelText("啟動檔"), "bin/blog");
  await userEvent.type(screen.getByLabelText("連接埠"), "8080");
}

describe("AddResourceDialog", () => {
  it("offers the resource types first, as the first of three steps", async () => {
    setup(plan());
    const types = within(screen.getByRole("group", { name: "要加入哪一種資源？" })).getAllByRole("radio");
    expect(types.map((r) => r.closest("label")?.querySelector("b")?.textContent)).toEqual(["服務", "機器", "路由器"]);
    expect([...document.querySelectorAll(".add-steps li")].map((x) => x.textContent)).toEqual(["1 類型", "2 設定", "3 確認"]);
    // The YAML import moved to the header menu of the list.
    expect(screen.queryByRole("button", { name: "匯入 YAML 文件" })).toBeNull();
  });

  it("starts the setup of a service with how LCM manages it and shows the fields of that choice", async () => {
    setup(plan());
    await next();
    const how = within(screen.getByRole("group", { name: "LCM 怎麼管理它" }));
    expect(how.getAllByRole("radio").map((r) => r.closest("label")?.querySelector("b")?.textContent)).toEqual(["從原始碼部署", "已在執行", "只監控"]);
    // A deployed service is grouped under its section headings, with the optional fields behind "進階".
    for (const heading of ["名稱與來源", "建置", "執行", "對外與備份"]) expect(screen.getByRole("heading", { name: heading })).toBeTruthy();
    expect(screen.getByText("進階").closest("details")?.open).toBe(false);
    await userEvent.click(how.getByRole("radio", { name: /已在執行/ }));
    expect(screen.getByLabelText("systemd 單元")).toBeTruthy();
    expect(screen.queryByLabelText("Git 網址")).toBeNull();
    await userEvent.click(how.getByRole("radio", { name: /只監控/ }));
    expect(screen.getByLabelText("健康檢查網址")).toBeTruthy();
  });

  it("offers this machine and another Linux machine, and the router model as a choice that can grow", async () => {
    setup(plan());
    await userEvent.click(screen.getByRole("radio", { name: /機器/ }));
    await next();
    const where = within(screen.getByRole("group", { name: "哪一台機器" })).getAllByRole("radio");
    expect(where.map((r) => r.closest("label")?.querySelector("b")?.textContent)).toEqual(["這台機器", "其他 Linux 機器"]);
    await userEvent.click(screen.getByRole("button", { name: "返回" }));
    await userEvent.click(screen.getByRole("radio", { name: /路由器/ }));
    await next();
    const model = within(screen.getByRole("group", { name: "路由器型號" })).getAllByRole("radio");
    expect(model).toHaveLength(1);
    expect(model[0]?.closest("label")?.textContent).toContain("小米路由器");
  });

  it("needs the details before it asks the server for a plan", async () => {
    const { calls } = setup(plan());
    await next();
    expect((screen.getByRole("button", { name: "下一步" }) as HTMLButtonElement).disabled).toBe(true);
    expect(calls).toEqual([]);
  });

  it("shows the plan and the root command, then creates the document it was given", async () => {
    const { calls, onClose } = setup(plan());
    await fillManaged();
    await next();
    expect(await screen.findByText("文件驗證通過")).toBeTruthy();
    // The plan request carries the typed draft and nothing else.
    const planCall = calls.find((c) => c.path.endsWith("/onboarding/plan"));
    expect(JSON.parse(planCall?.body ?? "{}")).toEqual({ kind: "managed", name: "blog", repository: "https://git.example/blog.git", branch: "main", build: "make", artifact: ".", start: "bin/blog", port: 8080 });
    expect(screen.getByText("等待授權")).toBeTruthy();
    expect(screen.getByText(LINE)).toBeTruthy();
    expect(screen.getByText("這會在主機設定中新增一筆項目。")).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "建立" }));
    expect(await screen.findByText("detail page")).toBeTruthy();
    const post = calls.find((c) => c.method === "POST" && c.path === "/api/v1/resources");
    expect(post?.body).toBe(plan().documents[0]?.yaml);
    expect(onClose).toHaveBeenCalled();
  });

  it("does not create a resource the server found problems in", async () => {
    const { calls } = setup(plan({ validation: { valid: false, issues: [{ path: "spec.config.unit", message: "unit is required" }], warnings: [] } }));
    await fillManaged();
    await next();
    expect(await screen.findByText(/unit is required/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "建立" }) as HTMLButtonElement).disabled).toBe(true);
    expect(calls.some((c) => c.method === "POST" && c.path.endsWith("/resources"))).toBe(false);
  });

  it("offers a machine its optional items and sends the ones chosen", async () => {
    const { calls } = setup(plan({ documents: [{ kind: "machine", name: "host", yaml: "x" }], items: [], commands: [] }));
    await userEvent.click(screen.getByRole("radio", { name: /機器/ }));
    await next();
    await userEvent.type(screen.getByLabelText("名稱"), "host");
    await userEvent.click(screen.getByRole("checkbox", { name: /安全防護/ }));
    await next();
    await waitFor(() => expect(calls.some((c) => c.path.endsWith("/onboarding/plan"))).toBe(true));
    expect(JSON.parse(calls.find((c) => c.path.endsWith("/onboarding/plan"))?.body ?? "{}")).toEqual({ kind: "machine", name: "host", items: ["security"] });
  });

  it("goes back from the review to the details without losing them", async () => {
    setup(plan());
    await fillManaged();
    await next();
    await screen.findByText("文件驗證通過");
    await userEvent.click(screen.getByRole("button", { name: "返回" }));
    expect((screen.getByLabelText("Git 網址") as HTMLInputElement).value).toBe("https://git.example/blog.git");
  });

  describe("another Linux machine", () => {
    const enrollment = {
      resource: "edge",
      enrollment: { id: "e1", resourceId: "m2", createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() },
      code: "CODE",
      serverUrl: "https://lcm.example",
      binary: { platform: "linux-amd64", sha256: "ab", size: 1 },
      command: "sudo sh -c 'lcm host join --code CODE --security'",
    };
    const credential = { id: "c1", createdAt: "2026-11-01T00:00:00Z", lastSeenAt: null as string | null, revokedAt: null, revokeReason: "", agent: { version: "1", commit: "", platform: "linux-amd64", grants: [], dropped: 0 } };
    let reported = false;
    const route = (path: string, method: string) => {
      if (method === "POST" && path.endsWith("/resources")) return jsonResponse({ name: "edge" }, 201);
      if (method === "POST" && path.endsWith("/enrollments")) return jsonResponse(enrollment, 201);
      if (path.endsWith("/agent")) {
        const state = reported ? "active" : "pending";
        return jsonResponse({ resource: "edge", state, server: { version: "1", commit: "" }, versionMatches: null, credential: reported ? { ...credential, lastSeenAt: new Date().toISOString() } : null, enrollment: null });
      }
      return undefined;
    };

    async function addRemote() {
      await userEvent.click(screen.getByRole("radio", { name: /機器/ }));
      await next();
      await userEvent.click(screen.getByRole("radio", { name: /其他 Linux 機器/ }));
      await userEvent.type(screen.getByLabelText("名稱"), "edge");
    }

    it("asks only what a remote machine needs and sends it as a remote draft", async () => {
      reported = false;
      const { calls } = setup(plan({ documents: [{ kind: "machine", name: "edge", yaml: "x" }], items: [], commands: [] }), route);
      await addRemote();
      // Power needs the local helper, so only the security component is offered.
      expect(screen.queryByRole("checkbox", { name: /電源/ })).toBeNull();
      await userEvent.click(screen.getByRole("checkbox", { name: /安全防護/ }));
      await next();
      await waitFor(() => expect(calls.some((c) => c.path.endsWith("/onboarding/plan"))).toBe(true));
      expect(JSON.parse(calls.find((c) => c.path.endsWith("/onboarding/plan"))?.body ?? "{}")).toEqual({ kind: "machine", name: "edge", remote: true, items: ["security"] });
    });

    it("shows the join command after creating and flips to connected on the first report", async () => {
      reported = false;
      const { calls, onClose } = setup(plan({ documents: [{ kind: "machine", name: "edge", yaml: "machine-yaml" }], items: [], commands: [] }), route);
      await addRemote();
      await userEvent.click(screen.getByRole("checkbox", { name: /安全防護/ }));
      await next();
      await screen.findByText("文件驗證通過");
      await userEvent.click(screen.getByRole("button", { name: "建立" }));
      expect(await screen.findByText(enrollment.command)).toBeTruthy();
      expect(screen.getByText("在新機器上以 root 執行這一行。這台機器必須已加入 tailnet。")).toBeTruthy();
      expect(screen.getByText(/只能使用一次/)).toBeTruthy();
      expect(await screen.findByText("等待第一次回報")).toBeTruthy();
      // The dialog stays open: it does not navigate away before the machine reports.
      expect(onClose).not.toHaveBeenCalled();
      const enroll = calls.filter((c) => c.path.endsWith("/enrollments"));
      expect(enroll).toHaveLength(1);
      expect(JSON.parse(enroll[0]?.body ?? "{}")).toEqual({ security: true });

      reported = true;
      expect(await screen.findByText("已連線", undefined, { timeout: 5000 })).toBeTruthy();
      await userEvent.click(screen.getByRole("button", { name: "前往機器頁" }));
      expect(onClose).toHaveBeenCalled();
      expect(await screen.findByText("config tab")).toBeTruthy();
    });
  });
});
