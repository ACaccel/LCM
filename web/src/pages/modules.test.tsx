import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../components/toast";
import { s } from "../strings";
import { ModulePage } from "./module-page";
import { CreateModuleDialog, ModulesTab } from "./modules";
import { jsonResponse } from "./resource/test-fixtures";

vi.mock("../components/yaml-editor-lazy", () => ({
  YamlEditor: ({ value, onChange, ariaLabel, readOnly }: { value: string; onChange?: (v: string) => void; ariaLabel: string; readOnly?: boolean }) => (
    <textarea aria-label={ariaLabel} value={value} readOnly={readOnly} onChange={(e) => onChange?.(e.target.value)} />
  ),
}));

afterEach(() => vi.unstubAllGlobals());

const actor = { kind: "user", id: "u", name: "admin" };
const summary = { name: "notify-ops", labels: {}, params: [{ name: "message" }, { name: "title" }], version: 2, updatedAt: "2026-12-09T01:30:00Z", updatedBy: actor };
const moduleYaml = "apiVersion: lcm/v2\nkind: Module\nmetadata:\n  name: notify-ops\nspec:\n  params: []\n  nodes:\n    - id: in\n      type: module.input\n";
const doc = (version: number) => ({ version, updatedAt: "2026-12-09T01:30:00Z", updatedBy: actor, document: { apiVersion: "lcm/v2", kind: "Module", metadata: { name: "notify-ops" }, spec: { params: [], nodes: [{ id: "in", type: "module.input" }] } } });

function render_(element: React.ReactNode, path: string, entry: string) {
  const router = createMemoryRouter([{ path, element }], { initialEntries: [entry] });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return router;
}

describe("modules tab", () => {
  it("lists a module with its latest version and parameter count, linking to its page", async () => {
    vi.stubGlobal("fetch", async () => jsonResponse({ items: [summary], nextCursor: null }));
    render_(<ModulesTab onCreate={() => undefined} />, "/automation/:tab", "/automation/modules");
    const row = (await screen.findByRole("link", { name: "notify-ops" })).closest("tr")!;
    expect(row.textContent).toContain(s.modules.versionOf(2));
    expect(row.textContent).toContain(s.modules.paramCount(2));
    expect(screen.getByRole("link", { name: "notify-ops" }).getAttribute("href")).toBe("/automation/modules/notify-ops");
  });

  it("explains what a module is and offers creating one when there is none", async () => {
    vi.stubGlobal("fetch", async () => jsonResponse({ items: [], nextCursor: null }));
    const created: string[] = [];
    render_(<ModulesTab onCreate={() => created.push("x")} />, "/automation/:tab", "/automation/modules");
    expect(await screen.findByText(s.modules.empty.title)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: s.modules.create }));
    expect(created).toEqual(["x"]);
  });

  it("refuses a bad or taken name and opens the module page on a new one", async () => {
    const router = render_(<CreateModuleDialog existing={new Set(["notify-ops"])} onClose={() => undefined} />, "/", "/");
    const dialog = await screen.findByRole("dialog");
    const field = within(dialog).getByLabelText(s.modules.newName);
    await userEvent.type(field, "Bad Name");
    expect(within(dialog).getByRole("button", { name: s.modules.createOpen }).hasAttribute("disabled")).toBe(true);
    await userEvent.clear(field);
    await userEvent.type(field, "notify-ops");
    expect(within(dialog).getByText(s.modules.exists)).toBeTruthy();
    await userEvent.clear(field);
    await userEvent.type(field, "fresh-one");
    await userEvent.click(within(dialog).getByRole("button", { name: s.modules.createOpen }));
    await waitFor(() => expect(router.state.location.pathname + router.state.location.search).toBe("/automation/modules/fresh-one?new=1"));
  });
});

describe("module page", () => {
  interface Write {
    method: string;
    path: string;
    ifMatch: string | null;
  }

  function mount(entry = "/automation/modules/notify-ops") {
    const writes: Write[] = [];
    vi.stubGlobal("fetch", async (req: Request) => {
      const url = new URL(req.url);
      if (req.method === "PUT") {
        writes.push({ method: req.method, path: url.pathname, ifMatch: req.headers.get("If-Match") });
        return jsonResponse(doc(3));
      }
      if (url.pathname === "/api/v1/export") return new Response(moduleYaml, { headers: { "Content-Type": "application/yaml" } });
      if (url.pathname === "/api/v1/modules/notify-ops") return jsonResponse(doc(2));
      if (url.pathname === "/api/v1/modules/notify-ops/versions") return jsonResponse({ items: [{ version: 2, createdAt: "2026-12-09T01:30:00Z", createdBy: actor }, { version: 1, createdAt: "2026-12-08T01:30:00Z", createdBy: actor }], nextCursor: null });
      if (url.pathname === "/api/v1/modules/notify-ops/versions/1") return jsonResponse({ ...doc(1), document: { ...doc(1).document, spec: { params: [], nodes: [] } } });
      if (url.pathname === "/api/v1/modules/fresh") return jsonResponse({ error: { code: "not_found", message: "missing", details: {} } }, 404);
      return jsonResponse({ items: [], nextCursor: null });
    });
    render_(<ModulePage />, "/automation/modules/:name", entry);
    return writes;
  }

  it("shows the latest version and its history, and keeps saving off until something changed", async () => {
    mount();
    expect(await screen.findByText(s.modules.page.summary(2))).toBeTruthy();
    expect(await screen.findByText(s.modules.versionOf(1))).toBeTruthy();
    expect((screen.getByRole("button", { name: s.modules.page.save }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("saves a changed module as a new version only after a diff confirmation, matching the version it started from", async () => {
    const writes = mount();
    await screen.findByText(s.modules.page.summary(2));
    const editor = screen.getByLabelText(s.modules.page.yamlLabel);
    await userEvent.type(editor, "# note");
    expect(screen.getByText(s.modules.page.unsaved)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: s.modules.page.save }));
    const dialog = await screen.findByRole("dialog");
    expect(writes).toEqual([]);
    expect(within(dialog).getByText(s.modules.page.reviewNote)).toBeTruthy();
    await userEvent.click(within(dialog).getByRole("button", { name: s.modules.page.reviewConfirm }));
    await waitFor(() => expect(writes).toEqual([{ method: "PUT", path: "/api/v1/modules/notify-ops", ifMatch: "2" }]));
    await waitFor(() => expect(screen.queryByText(s.modules.page.unsaved)).toBeNull());
  });

  it("opens an older version read-only and offers loading it", async () => {
    mount();
    await screen.findByText(s.modules.versionOf(1));
    const row = screen.getByText(s.modules.versionOf(1)).closest("li")!;
    await userEvent.click(within(row).getByRole("button", { name: s.modules.page.view }));
    expect(await screen.findByRole("region", { name: s.modules.page.viewing(1) })).toBeTruthy();
    expect(screen.getByRole("button", { name: s.modules.page.loadVersion })).toBeTruthy();
    expect(screen.getByRole("button", { name: s.modules.page.compare })).toBeTruthy();
  });

  it("starts a module that does not exist yet with ?new=1 and creates it without a version to match", async () => {
    vi.stubGlobal("fetch", async (req: Request) => {
      if (req.method === "PUT") return jsonResponse(doc(1));
      return jsonResponse({ error: { code: "not_found", message: "missing", details: {} } }, 404);
    });
    render_(<ModulePage />, "/automation/modules/:name", "/automation/modules/fresh?new=1");
    expect(await screen.findByText(s.modules.page.newBanner)).toBeTruthy();
    expect(screen.getByRole("button", { name: s.modules.page.saveFirst })).toBeTruthy();
  });

  it("says when the module does not exist", async () => {
    mount("/automation/modules/fresh");
    expect((await screen.findByRole("alert")).textContent).toContain(s.modules.page.notFound);
  });
});
