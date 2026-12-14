/** The five states of an object (resource, policy). Colors: red, amber, green, blue, grey. */
export type ObjectState = "bad" | "warn" | "ok" | "info" | "off";

/** What a one-off record (a run, a deployment, a backup) ended with. */
export type RecordOutcome = "succeeded" | "failed" | "waiting" | "running" | "cancelled" | "ended";
