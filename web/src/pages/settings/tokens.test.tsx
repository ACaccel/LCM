import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { s } from "../../strings";
import { jsonResponse } from "../resource/test-fixtures";
import { TokensPanel } from "./tokens";
import { ago, serve, show } from "./test-helpers";

afterEach(() => vi.unstubAllGlobals());

const token = (over: object) => ({ id: 1, name: "alerts", scope: "ingest", createdAt: ago(86_400_000 * 3), lastUsedAt: null, revokedAt: null, ...over });

describe("tokens tab", () => {
  it("lists active tokens in a table of the spec's columns and folds the revoked ones", async () => {
    serve({ "/api/v1/tokens": [token({}), token({ id: 2, name: "ci", scope: "admin", lastUsedAt: ago(120_000) }), token({ id: 3, name: "old", revokedAt: ago(1000) })] });
    show(<TokensPanel />);
    await screen.findByText("ci");
    const [main, folded] = screen.getAllByRole("table", { hidden: true });
    expect(within(main!).getAllByRole("columnheader").map((c) => c.textContent)).toEqual([s.common.status, s.settings.tokens.name, s.settings.tokens.scope, s.settings.tokens.created, s.settings.tokens.lastUsed, ""]);
    // The revoked token is behind the fold, not in the main table.
    expect(within(main!).queryByText("old")).toBeNull();
    expect(within(folded!).getByText("old")).toBeTruthy();
    expect(screen.getByText(s.settings.tokens.revokedGroup(1))).toBeTruthy();

    const alerts = within(main!).getByText("alerts").closest("tr")!;
    expect(within(alerts).getByText(s.settings.tokens.active)).toBeTruthy();
    expect(alerts.textContent).toContain(s.settings.tokens.scopeIngest);
    expect(alerts.textContent).toContain(s.settings.tokens.neverUsed);
    const ci = within(main!).getByText("ci").closest("tr")!;
    expect(ci.textContent).toContain(s.settings.tokens.scopeAdmin);
    expect(within(folded!).getByText(s.settings.tokens.revoked)).toBeTruthy();
  });

  it("revokes only after a confirmation that says what will happen", async () => {
    const calls = serve({ "/api/v1/tokens": [token({}), token({ id: 2, name: "ci" })] });
    const user = userEvent.setup();
    show(<TokensPanel />);
    await user.click(await screen.findByRole("button", { name: s.settings.tokens.revokeNamed("alerts") }));
    expect(calls).toEqual([]);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(s.ui.confirm.tiers.preview)).toBeTruthy();
    expect(within(dialog).getByText(s.settings.tokens.confirmRevoke("alerts"))).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: s.settings.tokens.revokeConfirm }));
    await waitFor(() => expect(calls).toEqual([{ method: "DELETE", path: "/api/v1/tokens/1" }]));
  });

  it("creates an ingest token unless admin is chosen explicitly, then shows its value once", async () => {
    const created: unknown[] = [];
    vi.stubGlobal("fetch", async (req: Request) => {
      if (req.method === "POST") {
        created.push(await req.json());
        return jsonResponse({ id: 9, name: "alerts", scope: "ingest", token: "lcm_secret_value", createdAt: "2026-11-05T00:00:00Z", lastUsedAt: null, revokedAt: null }, 201);
      }
      return jsonResponse({ items: [], nextCursor: null });
    });
    const user = userEvent.setup();
    show(<TokensPanel />);
    await user.click(await screen.findByRole("button", { name: s.settings.tokens.create }));
    expect((screen.getByLabelText(s.settings.tokens.scope) as HTMLSelectElement).value).toBe("ingest");
    await user.type(screen.getByLabelText(s.settings.tokens.name), "alerts");
    await user.click(screen.getByRole("button", { name: s.common.create }));
    await waitFor(() => expect(created).toEqual([{ name: "alerts", scope: "ingest" }]));

    const dialog = await screen.findByRole("dialog", { name: s.settings.tokens.createdTitle("alerts") });
    expect(within(dialog).getByText(s.settings.tokens.shownOnce)).toBeTruthy();
    expect((within(dialog).getByTestId("token-value") as HTMLInputElement).value).toBe("lcm_secret_value");
    expect(within(dialog).getByText(s.settings.tokens.scopeIngest)).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: s.common.copy })).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: s.settings.tokens.copiedClose }));
    // Once closed the value is gone from the page.
    expect(screen.queryByTestId("token-value")).toBeNull();
    expect(document.body.textContent).not.toContain("lcm_secret_value");
  });

  it("says there are no tokens yet", async () => {
    serve({ "/api/v1/tokens": [] });
    show(<TokensPanel />);
    expect(await screen.findByText(s.settings.tokens.empty)).toBeTruthy();
    expect(screen.getByRole("button", { name: s.settings.tokens.create })).toBeTruthy();
  });
});
