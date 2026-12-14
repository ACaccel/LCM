import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import type { ReactElement } from "react";
import { MemoryRouter } from "react-router";
import { vi } from "vitest";
import { ToastProvider } from "../../components/toast";
import { jsonResponse } from "../resource/test-fixtures";

/** Renders a settings panel with its providers. */
export function show(ui: ReactElement, path = "/settings") {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

/** A request the stub received: its method, path and JSON body. */
export interface Call {
  method: string;
  path: string;
  body?: unknown;
}

/** Serves list endpoints by path and records every write, with its body. */
export function serve(lists: Record<string, unknown[]>, objects: Record<string, unknown> = {}) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (req: Request) => {
    const url = new URL(req.url);
    if (req.method === "GET" && url.pathname in lists) return jsonResponse({ items: lists[url.pathname], nextCursor: null });
    if (req.method === "GET" && url.pathname in objects) return jsonResponse(objects[url.pathname]);
    if (req.method === "GET") return jsonResponse({ items: [], nextCursor: null });
    const text = await req.text();
    calls.push({ method: req.method, path: url.pathname, ...(text ? { body: JSON.parse(text) as unknown } : {}) });
    return jsonResponse({});
  });
  return calls;
}

export const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
