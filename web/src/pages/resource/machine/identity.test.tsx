import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResourceDetail } from "../../../api/types";
import { freshMachine, jsonResponse } from "../test-fixtures";
import { IdentityRebindDialog } from "./dialogs";

function changedMachine(): ResourceDetail {
  const machine = freshMachine();
  machine.machine!.status!.identity = "changed";
  machine.version = 4;
  return machine;
}

function renderDialog(machine: ResourceDetail) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <IdentityRebindDialog machine={machine} onClose={() => undefined} />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("IdentityRebindDialog", () => {
  it("states what accepting the identity does and needs a reason and the typed name", async () => {
    renderDialog(changedMachine());
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("workstation");
    expect(dialog.textContent).toContain("版本 4");
    const confirm = screen.getByRole("button", { name: "確認接受目前設備身分" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    await userEvent.type(screen.getByLabelText("理由"), "Host moved");
    expect(confirm.disabled).toBe(true);
    await userEvent.type(screen.getByLabelText("輸入 workstation 以確認"), "workstation");
    expect(confirm.disabled).toBe(false);
  });

  it("sends the reason and the typed name at the version it was opened at", async () => {
    const posts: { path: string; match: string | null; body: Record<string, unknown> }[] = [];
    vi.stubGlobal("fetch", async (req: Request) => {
      const url = new URL(req.url);
      if (req.method === "POST") {
        posts.push({ path: url.pathname, match: req.headers.get("If-Match"), body: JSON.parse(await req.clone().text()) as Record<string, unknown> });
        return jsonResponse(freshMachine());
      }
      return jsonResponse({ error: { message: "Unexpected fixture request" } }, 404);
    });
    renderDialog(changedMachine());
    await userEvent.type(screen.getByLabelText("理由"), "Host moved");
    await userEvent.type(screen.getByLabelText("輸入 workstation 以確認"), "workstation");
    await userEvent.click(screen.getByRole("button", { name: "確認接受目前設備身分" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toEqual({
      path: "/api/v1/resources/workstation/identity/rebind",
      match: "4",
      body: { reason: "Host moved", confirm: "workstation" },
    });
  });
});
