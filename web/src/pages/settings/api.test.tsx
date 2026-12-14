import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { s } from "../../strings";
import { ApiPanel } from "./api";
import { serve, show } from "./test-helpers";

afterEach(() => vi.unstubAllGlobals());

const file = (over: object = {}) => ({ path: "/usr/local/bin/lcm-self-install", state: "up_to_date", installed: "aaa", embedded: "aaa", detail: "", ...over });
const component = (over: object = {}) => ({ name: "self-deploy", state: "up_to_date", files: [file()], ...over });
const policy = (name: string, triggers: object[], deployed = true) => ({ name, deployed, triggers });
const webhook = (name: string, hmacSecret?: string) => ({ id: `wh-${name}`, type: "trigger.webhook", props: { name, ...(hmacSecret ? { hmacSecret } : {}) } });

function install(components: object[], policies: object[]) {
  return serve({ "/api/v1/host/components": components, "/api/v1/policies": policies, "/api/v1/host/connections": [] });
}

describe("API and integrations", () => {
  it("falls back to showing the host components here while no machine resource stands for the host: the banner appears only when a component is behind this build", async () => {
    install([component({ name: "self-deploy", state: "outdated", files: [file({ state: "outdated", installed: "aaa", embedded: "bbb" })] }), component({ name: "security", state: "not_installed", files: [] })], []);
    const user = userEvent.setup();
    const write = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText: write }, configurable: true });
    show(<ApiPanel />);
    await screen.findByRole("table", { name: s.settings.host.title });
    const banner = document.querySelector<HTMLElement>(".ui-banner")!;
    expect(within(banner).getByText(s.hostDrift.command, { selector: "code" })).toBeTruthy();
    await user.click(within(banner).getByRole("button", { name: s.settings.host.copyCommand }));
    await waitFor(() => expect(write).toHaveBeenCalledWith(s.hostDrift.command));
    // An optional component that is not installed is a choice, not a finding.
    const table = screen.getByRole("table", { name: s.settings.host.title });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    expect(within(rows[1]!).getByText(s.settings.host.optional)).toBeTruthy();
  });

  it("leaves the host components to the local machine's page once a machine resource stands for the host", async () => {
    const machine = { id: "m1", name: "workstation", type: "machine", adapter: "local", phase: "managed" };
    serve({ "/api/v1/host/components": [component({ state: "outdated" })], "/api/v1/policies": [], "/api/v1/host/connections": [], "/api/v1/resources": [machine] });
    show(<ApiPanel />);
    await screen.findByRole("table", { name: s.settings.endpoints.title });
    expect(screen.queryByRole("table", { name: s.settings.host.title })).toBeNull();
    expect(screen.queryByText(s.hostDrift.command)).toBeNull();
  });

  it("shows the units of the deploy helper's service output as a count with their names", async () => {
    install([component({ name: "deploy", journal: ["app.service", "db.socket"] }), component({ name: "core" })], []);
    show(<ApiPanel />);
    expect(await screen.findByText(s.settings.host.journal(2, ["app.service", "db.socket"].join(s.punct.list)))).toBeTruthy();
    expect(screen.getAllByText(/app\.service/)).toHaveLength(1);
  });

  it("shows no banner when everything matches", async () => {
    install([component()], []);
    show(<ApiPanel />);
    await screen.findByRole("table", { name: s.settings.host.title });
    expect(screen.queryByText(s.hostDrift.command)).toBeNull();
  });

  it("lists the address of every inbound endpoint built from the console origin, with a copy button", async () => {
    install([component()], [policy("deploy", [webhook("deploy-hook"), webhook("signed-hook", "secret")]), policy("idle", [webhook("never")], false)]);
    const user = userEvent.setup();
    const write = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText: write }, configurable: true });
    show(<ApiPanel />);
    const table = await screen.findByRole("table", { name: s.settings.endpoints.title });
    const base = `${window.location.origin}/api/v1`;
    for (const url of [`${base}/hooks/alerts/alertmanager`, `${base}/hooks/alerts/generic`, `${base}/heartbeats/{resource}/{check}`, `${base}/hooks/github`]) {
      expect(within(table).getByText(url)).toBeTruthy();
    }
    // Webhooks come from deployed policies only; a signed one needs no token.
    await within(table).findByText(`${base}/hooks/deploy-hook`);
    expect(within(table).getByText(`${base}/hooks/signed-hook`)).toBeTruthy();
    expect(within(table).queryByText(`${base}/hooks/never`)).toBeNull();
    expect(within(table).getByText(s.settings.endpoints.signed, { exact: false })).toBeTruthy();
    const row = within(table).getByText(`${base}/hooks/alerts/generic`).closest("tr")!;
    await user.click(within(row).getByRole("button", { name: s.common.copy }));
    await waitFor(() => expect(write).toHaveBeenCalledWith(`${base}/hooks/alerts/generic`));
    // The remote-reachable address may differ from the console's.
    expect(screen.getByText(s.settings.endpoints.about(window.location.origin))).toBeTruthy();
  });

  it("explains the generic webhook address when no deployed policy listens", async () => {
    install([component()], [policy("deploy", [])]);
    show(<ApiPanel />);
    expect(await screen.findByText(s.settings.endpoints.webhookNone)).toBeTruthy();
  });

  it("holds the token list above the inbound endpoints and says that alert endpoints need an ingest token", async () => {
    serve({ "/api/v1/host/components": [component()], "/api/v1/policies": [], "/api/v1/host/connections": [], "/api/v1/tokens": [{ id: 1, name: "alerts", scope: "ingest", createdAt: new Date().toISOString(), lastUsedAt: null, revokedAt: null }] });
    show(<ApiPanel />);
    const tokens = await screen.findByRole("table", { name: s.settings.tabs.tokens });
    const endpoints = await screen.findByRole("table", { name: s.settings.endpoints.title });
    expect(tokens.compareDocumentPosition(endpoints) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText(s.settings.endpoints.ingestHint)).toBeTruthy();
  });

  it("opens the create dialog from the endpoint list, with the ingest scope selected", async () => {
    serve({ "/api/v1/host/components": [component()], "/api/v1/policies": [], "/api/v1/host/connections": [], "/api/v1/tokens": [] });
    const user = userEvent.setup();
    show(<ApiPanel />, "/settings/api");
    await user.click(await screen.findByRole("link", { name: s.settings.endpoints.createToken }));
    const dialog = await screen.findByRole("dialog", { name: s.settings.tokens.createTitle });
    expect((within(dialog).getByLabelText(s.settings.tokens.scope) as HTMLSelectElement).value).toBe("ingest");
  });
});
