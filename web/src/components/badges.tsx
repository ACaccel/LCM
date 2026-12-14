import type { ResourceTypeName } from "../api/types";
import { s } from "../strings";
import { Tag } from "./ui";

export function TypeTag({ type, adapter }: { type: ResourceTypeName; adapter?: string }) {
  return <Tag title={s.resources.columns.type}>{adapter ? `${s.resourceType[type]} · ${adapter}` : s.resourceType[type]}</Tag>;
}
