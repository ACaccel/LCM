import type { StatusView } from "../../lib/status";

export interface CoverageRow {
  key: string;
  label: string;
  optional?: boolean;
  view: StatusView;
  available: boolean;
  reason: string;
}
