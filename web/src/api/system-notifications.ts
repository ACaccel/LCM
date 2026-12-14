import { queryOptions } from "@tanstack/react-query";
import { client, unwrap } from "./client";
import type { components } from "./schema";

type S = components["schemas"];
export type SystemNotifications = S["SystemNotifications"];

export const systemNotificationsKey = ["system-notifications"] as const;

// The console shows the heartbeat and the queue of policy messages, so the read refreshes on its own.
export const systemNotificationsQuery = () =>
  queryOptions({
    queryKey: systemNotificationsKey,
    queryFn: ({ signal }) => unwrap(client.GET("/system-notifications", { signal })),
    staleTime: 0,
    refetchInterval: 15_000,
  });
