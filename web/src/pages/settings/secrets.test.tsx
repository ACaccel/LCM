import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { s } from "../../strings";
import { jsonResponse } from "../resource/test-fixtures";
import { SecretsPanel } from "./secrets";
import { ago, serve, show } from "./test-helpers";

afterEach(() => vi.unstubAllGlobals());

const secret = (over: object) => ({ name: "discord-ops", state: "set", source: "file", problem: null, modified: ago(3_600_000), usedBy: [], protected: false, protectedBy: [], ...over });
const t = s.settings.secrets;

describe("secrets panel", () => {
  it("lists names with where they are used, and says who manages each", async () => {
    serve({
      "/api/v1/secrets": [
        secret({ usedBy: [{ kind: "policy", name: "notify-deploys" }, { kind: "connection", name: "home-router" }] }),
        secret({ name: "security-token", protected: true, protectedBy: ["LCM_SECURITY_TOKEN_SECRET"] }),
        secret({ name: "from-env", source: "environment", modified: null }),
        secret({ name: "api-key", state: "missing", source: "none", modified: null, usedBy: [{ kind: "policy", name: "watcher" }] }),
        secret({ name: "loose", state: "unusable", problem: "mode" }),
      ],
    });
    show(<SecretsPanel />);
    const table = await screen.findByRole("table", { name: t.title });
    expect(within(table).getAllByRole("columnheader").map((c) => c.textContent)).toEqual([t.heads.name, t.heads.usedBy, t.heads.modified, t.heads.status, ""]);

    const used = within(table).getByText("discord-ops").closest("tr")!;
    expect(within(used).getByRole("link", { name: t.usedByLabel(t.kinds["policy"]!, "notify-deploys") }).getAttribute("href")).toBe("/automation/policies/notify-deploys");
    expect(used.textContent).toContain(t.usedByLabel(t.kinds["connection"]!, "home-router"));

    // A secret that server settings name offers no action and says why.
    const locked = within(table).getByText("security-token").closest("tr")!;
    expect(within(locked).getByText(t.protected)).toBeTruthy();
    expect(locked.textContent).toContain("LCM_SECURITY_TOKEN_SECRET");
    expect(within(locked).queryByRole("button")).toBeNull();
    const env = within(table).getByText("from-env").closest("tr")!;
    expect(within(env).getByText(t.environment)).toBeTruthy();
    expect(within(env).queryByRole("button")).toBeNull();

    // A name only documents mention is offered for creation, not for deletion.
    const missing = within(table).getByText("api-key").closest("tr")!;
    expect(within(missing).getByText(t.states["missing"]!)).toBeTruthy();
    expect(within(missing).getByRole("button", { name: t.createMissingNamed("api-key") })).toBeTruthy();
    expect(within(missing).queryByRole("button", { name: t.deleteNamed("api-key") })).toBeNull();
    expect(within(within(table).getByText("loose").closest("tr")!).getByText(t.problems["mode"]!)).toBeTruthy();
  });

  it("creates a secret from a password field, after asking for the account password", async () => {
    const puts: { path: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", async (req: Request) => {
      const url = new URL(req.url);
      if (req.method === "PUT") {
        puts.push({ path: url.pathname, body: await req.json() });
        return jsonResponse(secret({ name: "api-key" }), 201);
      }
      return jsonResponse({ items: [], nextCursor: null });
    });
    const user = userEvent.setup();
    show(<SecretsPanel />);
    await user.click(await screen.findByRole("button", { name: t.create }));
    const dialog = await screen.findByRole("dialog", { name: t.createTitle });

    const value = within(dialog).getByLabelText(t.value) as HTMLInputElement;
    expect(value.type).toBe("password");
    expect(value.getAttribute("autocomplete")).toBe("off");
    const save = within(dialog).getByRole("button", { name: t.save }) as HTMLButtonElement;
    await user.type(within(dialog).getByLabelText(t.name), "api-key");
    await user.type(value, "pasted-value");
    expect(save.disabled).toBe(true);
    await user.type(within(dialog).getByLabelText(t.password), "my account password");
    await user.click(save);
    await waitFor(() => expect(puts).toEqual([{ path: "/api/v1/secrets/api-key", body: { value: "pasted-value", password: "my account password" } }]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // Nothing the user typed is left on the page.
    expect(document.body.textContent).not.toContain("pasted-value");
  });

  it("replaces a value without showing the old one, and says a wrong password in words", async () => {
    vi.stubGlobal("fetch", async (req: Request) => {
      const url = new URL(req.url);
      if (req.method === "PUT") return jsonResponse({ error: { code: "reauthentication_failed", message: "the password is not correct", details: {} } }, 403);
      return url.pathname === "/api/v1/secrets" ? jsonResponse({ items: [secret({})], nextCursor: null }) : jsonResponse({ items: [], nextCursor: null });
    });
    const user = userEvent.setup();
    show(<SecretsPanel />);
    await user.click(await screen.findByRole("button", { name: t.replaceNamed("discord-ops") }));
    const dialog = await screen.findByRole("dialog", { name: t.replaceTitle("discord-ops") });
    expect((within(dialog).getByLabelText(t.name) as HTMLInputElement).readOnly).toBe(true);
    expect((within(dialog).getByLabelText(t.value) as HTMLInputElement).value).toBe("");
    await user.type(within(dialog).getByLabelText(t.value), "new-value");
    await user.type(within(dialog).getByLabelText(t.password), "wrong");
    await user.click(within(dialog).getByRole("button", { name: t.save }));
    expect(await within(dialog).findByText(t.errors["reauthentication_failed"]!)).toBeTruthy();
    // The dialog stays open for another try.
    expect(screen.getByRole("dialog", { name: t.replaceTitle("discord-ops") })).toBeTruthy();
  });

  it("deletes an unused secret after a preview, with the password", async () => {
    const calls = serve({ "/api/v1/secrets": [secret({})] });
    const user = userEvent.setup();
    show(<SecretsPanel />);
    await user.click(await screen.findByRole("button", { name: t.deleteNamed("discord-ops") }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(s.ui.confirm.tiers.preview)).toBeTruthy();
    const confirm = within(dialog).getByRole("button", { name: t.deleteConfirm }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    await user.type(within(dialog).getByLabelText(t.password), "pw");
    await user.click(confirm);
    await waitFor(() => expect(calls).toEqual([{ method: "DELETE", path: "/api/v1/secrets/discord-ops", body: { password: "pw", force: false } }]));
  });

  it("asks for the name and a reason before force-deleting a secret that is still used", async () => {
    const calls = serve({ "/api/v1/secrets": [secret({ usedBy: [{ kind: "policy", name: "notify-deploys" }] })] });
    const user = userEvent.setup();
    show(<SecretsPanel />);
    await user.click(await screen.findByRole("button", { name: t.deleteNamed("discord-ops") }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(s.ui.confirm.tiers.typed)).toBeTruthy();
    expect(within(dialog).getByText(t.confirmDeleteUsed("discord-ops", 1))).toBeTruthy();
    const confirm = within(dialog).getByRole("button", { name: t.deleteConfirm }) as HTMLButtonElement;
    await user.type(within(dialog).getByLabelText(t.password), "pw");
    await user.type(within(dialog).getByLabelText(s.ui.confirm.reason), "retired");
    expect(confirm.disabled).toBe(true);
    await user.type(within(dialog).getByLabelText(s.ui.confirm.typeLabel("discord-ops")), "discord-ops");
    await user.click(confirm);
    await waitFor(() => expect(calls).toEqual([{ method: "DELETE", path: "/api/v1/secrets/discord-ops", body: { password: "pw", force: true, reason: "retired" } }]));
  });

  it("opens the create dialog from a link with ?secret=new", async () => {
    serve({ "/api/v1/secrets": [] });
    show(<SecretsPanel />, "/settings/api?secret=new&name=api-key");
    const dialog = await screen.findByRole("dialog", { name: t.createTitle });
    expect((within(dialog).getByLabelText(t.name) as HTMLInputElement).value).toBe("api-key");
  });
});
