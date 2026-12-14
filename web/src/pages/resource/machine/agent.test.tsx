import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentState, EnrollmentCreated } from "../../../api/types";
import { ToastProvider } from "../../../components/toast";
import { freshMachine, jsonResponse } from "../test-fixtures";
import { agentView, AgentPanel, JoinCommand } from "./agent";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const remote = { ...freshMachine(), name: "edge", adapter: "agent" };
const info = { version: "1.4.0", commit: "abc", platform: "linux-amd64", grants: ["monitor", "security"] as ("monitor" | "security")[], dropped: 0 };
const credential = { id: "c1", createdAt: "2026-11-01T00:00:00Z", lastSeenAt: new Date().toISOString(), revokedAt: null, revokeReason: "", agent: info };
const state = (over: Partial<AgentState> = {}): AgentState => ({
  resource: "edge",
  state: "active",
  server: { version: "1.4.0", commit: "abc" },
  versionMatches: true,
  credential,
  enrollment: null,
  ...over,
});

const created: EnrollmentCreated = {
  resource: "edge",
  enrollment: { id: "e1", resourceId: "m2", createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() },
  code: "CODE",
  serverUrl: "https://lcm.example",
  binary: { platform: "linux-amd64", sha256: "ab", size: 1 },
  command: "sudo sh -c 'join --code CODE'",
};

interface Call {
  method: string;
  path: string;
  body: unknown;
}

function setup(agent: AgentState) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (req: Request) => {
    const path = decodeURIComponent(new URL(req.url).pathname);
    const text = req.method === "GET" ? "" : await req.text();
    if (req.method !== "GET") calls.push({ method: req.method, path, body: text ? JSON.parse(text) : undefined });
    if (path.endsWith("/enrollments")) return jsonResponse(created, 201);
    if (path.endsWith("/revoke")) return jsonResponse({ resource: "edge", credentialId: "c1", cancelled: 0 });
    return jsonResponse(agent);
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}>
      <ToastProvider>
        <AgentPanel detail={remote} selector="edge" />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return calls;
}

describe("agentView", () => {
  it("says the connection in words for every state", () => {
    expect(agentView({ state: "notEnrolled", credential: null }).label).toBe("尚未產生加入指令");
    expect(agentView({ state: "pending", credential: null }).label).toBe("等待第一次回報");
    expect(agentView({ state: "active", credential: { ...credential, lastSeenAt: null } }).label).toBe("等待第一次回報");
    expect(agentView({ state: "active", credential })).toMatchObject({ label: "已連線", tone: "ok", reporting: true });
    expect(agentView({ state: "active", credential }, false)).toMatchObject({ label: "已連線，但最近沒有回報", tone: "warn" });
    expect(agentView({ state: "revoked", credential: { ...credential, revokedAt: "2026-11-02T00:00:00Z" } })).toMatchObject({ label: "已撤銷", tone: "bad" });
  });
});

describe("AgentPanel", () => {
  it("shows a reporting agent with its build and grants and offers revoking, not a new command", async () => {
    setup(state({ credential: { ...credential, agent: { ...info, dropped: 3 } } }));
    expect(await screen.findByText("已連線")).toBeTruthy();
    expect(screen.getByText("1.4.0")).toBeTruthy();
    expect(screen.getByText("linux-amd64")).toBeTruthy();
    expect(screen.getByText(/安全防護/)).toBeTruthy();
    expect(screen.getByText("遺失的回報")).toBeTruthy();
    expect(screen.queryByText(/版本不同|的版本是/)).toBeNull();
    expect(screen.queryByRole("button", { name: "產生新的加入指令" })).toBeNull();
    expect(screen.getByText("有效")).toBeTruthy();
    expect(screen.getByRole("button", { name: "撤銷" })).toBeTruthy();
  });

  it("warns in words when the agent runs another build than LCM", async () => {
    setup(state({ versionMatches: false, credential: { ...credential, agent: { ...info, version: "1.3.0" } }, server: { version: "1.4.0", commit: "def" } }));
    expect(await screen.findByText(/Agent 的版本是 1\.3\.0，LCM 是 1\.4\.0/)).toBeTruthy();
  });

  it("waits for the first report without agent facts", async () => {
    setup(state({ state: "pending", credential: null, versionMatches: null, enrollment: { id: "e", resourceId: "m", createdAt: "2026-11-01T00:00:00Z", expiresAt: "2026-11-01T01:00:00Z" } }));
    expect(await screen.findByText("等待第一次回報")).toBeTruthy();
    expect(screen.queryByText("最後回報")).toBeNull();
    expect(screen.getByRole("button", { name: "產生新的加入指令" })).toBeTruthy();
  });

  it("revokes only with a reason and tells the data is rejected afterwards", async () => {
    const calls = setup(state());
    await userEvent.click(await screen.findByRole("button", { name: "撤銷" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/拒絕這台機器之後送來的所有回報/)).toBeTruthy();
    const confirm = within(dialog).getByRole("button", { name: "撤銷" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    await userEvent.type(within(dialog).getByLabelText("原因"), "reinstalled");
    await userEvent.click(confirm);
    await waitFor(() => expect(calls).toContainEqual({ method: "POST", path: "/api/v1/resources/edge/agent/revoke", body: { reason: "reinstalled" } }));
  });

  it("creates a new join command for a revoked machine and shows it", async () => {
    const calls = setup(state({ state: "revoked", versionMatches: null, credential: { ...credential, revokedAt: "2026-11-02T00:00:00Z", revokeReason: "lost" } }));
    expect(await screen.findByText("已撤銷")).toBeTruthy();
    expect(screen.getByText(/lost/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "撤銷" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "產生新的加入指令" }));
    const dialog = screen.getByRole("dialog");
    // The security component was installed before, so it stays chosen.
    expect((within(dialog).getByRole("checkbox") as HTMLInputElement).checked).toBe(true);
    await userEvent.click(within(dialog).getByRole("button", { name: "產生" }));
    expect(await within(dialog).findByText(created.command)).toBeTruthy();
    expect(calls).toContainEqual({ method: "POST", path: "/api/v1/resources/edge/enrollments", body: { security: true } });
  });
});

describe("JoinCommand", () => {
  it("names where to run the command and how long the code lasts", () => {
    render(
      <ToastProvider>
        <JoinCommand enrollment={created} />
      </ToastProvider>,
    );
    expect(screen.getByText("在新機器上以 root 執行這一行。這台機器必須已加入 tailnet。")).toBeTruthy();
    expect(screen.getByText(created.command)).toBeTruthy();
    expect(screen.getByText(/剩 60 分鐘.*只能使用一次/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "複製" })).toBeTruthy();
  });

  it("says when the code has expired", () => {
    render(
      <ToastProvider>
        <JoinCommand enrollment={{ ...created, enrollment: { ...created.enrollment, expiresAt: new Date(Date.now() - 1000).toISOString() } }} />
      </ToastProvider>,
    );
    expect(screen.getByText(/這個加入指令已過期/)).toBeTruthy();
  });
});
