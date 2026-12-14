import { queryOptions } from "@tanstack/react-query";
import { client, unwrap } from "./client";
import type { components } from "./schema";

type S = components["schemas"];
export type SystemNotifications = S["SystemNotifications"];
export type SystemNoticeKind = S["SystemNotificationKind"];
export type SystemNotificationsUpdate = S["SystemNotificationsUpdate"];

export const systemNotificationsKey = ["system-notifications"] as const;

// The console shows the last send and the heartbeat, so the read refreshes on its own.
export const systemNotificationsQuery = () =>
  queryOptions({
    queryKey: systemNotificationsKey,
    queryFn: ({ signal }) => unwrap(client.GET("/system-notifications", { signal })),
    staleTime: 0,
    refetchInterval: 15_000,
  });

/** Saves the switches; the reviewed version travels with the request so another operator's change is never overwritten. */
export const saveSystemNotifications = (version: number, body: SystemNotificationsUpdate) =>
  unwrap(client.PUT("/system-notifications", { params: { header: { "If-Match": `"${version}"` } }, body }));
