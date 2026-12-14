import type { BackupSource } from "../../api/types";

/** A source as the operator wrote it: its type and path, database or program. */
export function describeSource(src: BackupSource): string {
  switch (src.type) {
    case "files":
    case "sqlite":
      return `${src.type} ${src.path ?? ""}`;
    case "postgres":
    case "mongodb":
      return `${src.type} ${src.database ?? ""}${src.users ? " + users" : ""}`;
    default:
      return `${src.type} ${(src.argv ?? []).join(" ")}`;
  }
}

/** Whether a restore puts a source back: command output is only kept. */
export function restorable(src: BackupSource): boolean {
  return src.type !== "command";
}

/** Whether a set holds the users and roles of a MongoDB instance, which a restore may put back. */
export function holdsUsers(sources: BackupSource[]): boolean {
  return sources.some((src) => src.type === "mongodb" && !!src.users);
}
