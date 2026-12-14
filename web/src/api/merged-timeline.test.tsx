import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { jsonResponse } from "../pages/resource/test-fixtures";
import { useMergedTimeline } from "./merged-timeline";
import type { TimelineEntry } from "./types";

const entryAt = (time: string, summary: string): TimelineEntry => ({ id: 1, resource: "gateway", time, kind: "alert", ref: summary, summary, data: {}, summaryMessage: { code: "", params: {}, message: summary } });
const eventAt = (id: number, occurredAt: string, reason: string) => ({
  id,
  resourceId: "router-1",
  source: "poll",
  kind: "router.health.changed",
  severity: "info",
  occurredAt,
  ingestedAt: occurredAt,
  historical: false,
  reason,
});

// Entries and events interleave: A 10:00, E1 09:30, B 09:00, C 08:00, E2 07:00, E3 06:00.
const timelinePages: Record<string, { items: TimelineEntry[]; nextCursor: string | null }> = {
  first: { items: [entryAt("2026-11-04T10:00:00Z", "entry A"), entryAt("2026-11-04T09:00:00Z", "entry B")], nextCursor: "t2" },
  t2: { items: [entryAt("2026-11-04T08:00:00Z", "entry C")], nextCursor: null },
};
const eventPages: Record<string, { items: ReturnType<typeof eventAt>[]; nextCursor: string | null }> = {
  first: { items: [eventAt(3, "2026-11-04T09:30:00Z", "event one"), eventAt(2, "2026-11-04T07:00:00Z", "event two")], nextCursor: "e2" },
  e2: { items: [eventAt(1, "2026-11-04T06:00:00Z", "event three")], nextCursor: null },
};

function setup(kinds: readonly string[]) {
  const timelineReads: URLSearchParams[] = [];
  const eventReads: URLSearchParams[] = [];
  vi.stubGlobal("fetch", async (req: Request) => {
    const url = new URL(req.url);
    if (url.pathname.endsWith("/timeline")) {
      timelineReads.push(url.searchParams);
      return jsonResponse(timelinePages[url.searchParams.get("cursor") ?? "first"]);
    }
    eventReads.push(url.searchParams);
    return jsonResponse(eventPages[url.searchParams.get("cursor") ?? "first"]);
  });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>;
  const hook = renderHook(() => useMergedTimeline({ resource: "gateway", kinds, observations: "gateway" }), { wrapper });
  const shown = () => hook.result.current.entries.map((e) => e.summary);
  return { timelineReads, eventReads, hook, shown };
}

afterEach(() => vi.unstubAllGlobals());

describe("merged timeline", () => {
  it("merges entries and events by time and loads the stream that bounds the list", async () => {
    const { timelineReads, eventReads, hook, shown } = setup([]);
    await waitFor(() => expect(shown()).toHaveLength(3));
    // Event two is older than what the timeline has loaded, so it waits for the timeline's next page.
    expect(eventReads).toHaveLength(1);
    expect(shown()[0]).toBe("entry A");
    expect(shown()[2]).toBe("entry B");
    expect(eventReads[0]?.get("order")).toBe("desc");

    act(() => hook.result.current.fetchNextPage());
    await waitFor(() => expect(shown()).toHaveLength(5));
    expect(shown()[3]).toBe("entry C");
    expect(timelineReads.map((p) => p.get("cursor"))).toEqual([null, "t2"]);
    expect(eventReads).toHaveLength(1);

    act(() => hook.result.current.fetchNextPage());
    await waitFor(() => expect(shown()).toHaveLength(6));
    expect(eventReads.map((p) => p.get("cursor"))).toEqual([null, "e2"]);
    expect(timelineReads).toHaveLength(2);
    expect(hook.result.current.hasNextPage).toBe(false);
  });

  it("reads only events when only the observation kind is selected", async () => {
    const { timelineReads, eventReads, shown } = setup(["observation"]);
    await waitFor(() => expect(shown()).toHaveLength(2));
    expect(timelineReads).toHaveLength(0);
    expect(eventReads.length).toBeGreaterThan(0);
  });

  it("leaves the events out when the observation kind is not among the selected kinds", async () => {
    const { timelineReads, eventReads, shown } = setup(["alert"]);
    await waitFor(() => expect(shown()).toHaveLength(2));
    expect(eventReads).toHaveLength(0);
    expect(timelineReads[0]?.getAll("kinds")).toEqual(["alert"]);
  });
});
