import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GrantItem } from "../../api/types";
import { ToastProvider } from "../../components/toast";
import { hasOutput, ServiceOutputCard } from "./output";
import { jsonResponse, resourceFixture } from "./test-fixtures";

const grants = (item: Partial<GrantItem>) => ({
  host: { readable: true },
  items: [{ key: "output", state: "granted", via: "none", ...item }],
  commands: [{ id: "journal", line: "sudo bin/lcm host journal web.service", items: ["output"], changes: [], existing: false }],
});

function setup(grantBody: ReturnType<typeof grants>, detail = resourceFixture({ name: "web" })) {
  const reads: URL[] = [];
  vi.stubGlobal("fetch", async (req: Request) => {
    const url = new URL(req.url);
    if (url.pathname.endsWith("/grants")) return jsonResponse(grantBody);
    if (url.pathname.endsWith("/output")) {
      reads.push(url);
      return jsonResponse({ source: "journal", lines: ["2026-11-01T10:00:00+0000 web[1]: started", "2026-11-01T10:00:01+0000 web[1]: ready"], truncated: false });
    }
    return jsonResponse({ items: [], nextCursor: null });
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <MemoryRouter>
          <ServiceOutputCard detail={detail} selector="web" />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { reads };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("service output block", () => {
  it("reads nothing until the button is pressed, then shows the lines and the unfiltered notice", async () => {
    const { reads } = setup(grants({}));
    const button = await screen.findByRole("button", { name: "讀取最近 200 行" });
    expect(reads).toHaveLength(0);
    expect(screen.getByText(/未經過濾/)).toBeTruthy();
    await userEvent.click(button);
    const viewer = await screen.findByRole("log");
    expect(viewer.textContent).toContain("web[1]: ready");
    expect(reads).toHaveLength(1);
    expect(reads[0]!.searchParams.get("lines")).toBe("200");
    expect(screen.getByRole("button", { name: "重新整理" })).toBeTruthy();
  });

  it("reads the chosen number of lines", async () => {
    const { reads } = setup(grants({}));
    await userEvent.click(await screen.findByRole("button", { name: "500" }));
    await userEvent.click(await screen.findByRole("button", { name: "讀取最近 500 行" }));
    await waitFor(() => expect(reads).toHaveLength(1));
    expect(reads[0]!.searchParams.get("lines")).toBe("500");
  });

  it("says what is missing and shows the root command while the grant is waiting", async () => {
    const { reads } = setup(grants({ state: "waiting", via: "component", command: "journal" }));
    expect(await screen.findByText("主機尚未允許 LCM 讀取這個服務的輸出。")).toBeTruthy();
    expect(screen.getByText("sudo bin/lcm host journal web.service")).toBeTruthy();
    const button = screen.getByRole("button", { name: "讀取最近 200 行" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(reads).toHaveLength(0);
  });
});

describe("hasOutput", () => {
  it("is true for journal, container and managed services with a process, false for others", () => {
    const base = resourceFixture({ name: "web" });
    const withAdapter = (adapter: string, config: Record<string, unknown>) => ({ ...base, adapter, document: { ...base.document, spec: { ...base.document.spec, adapter, config } } });
    expect(hasOutput(base)).toBe(true);
    expect(hasOutput(withAdapter("docker", { container: "web" }))).toBe(true);
    expect(hasOutput(withAdapter("managed", { start: "bin/web" }))).toBe(true);
    expect(hasOutput(withAdapter("managed", {}))).toBe(false);
    expect(hasOutput(withAdapter("command", {}))).toBe(false);
    expect(hasOutput(withAdapter("external", {}))).toBe(false);
  });
});
