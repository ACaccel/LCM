import type { RangeKey } from "./chart";
import { Segmented } from "./filter-chips";
import { s } from "../strings";

const KEYS: readonly RangeKey[] = ["24h", "7d", "30d"];

/** The range of one chart: "24 h | 7 d | 30 d" in the shared segmented style. */
export function ChartRange({ value, onChange, label = s.chart.range }: { value: RangeKey; onChange: (v: RangeKey) => void; label?: string }) {
  return <Segmented<RangeKey> label={label} options={KEYS.map((k) => ({ value: k, label: s.chart.ranges[k] ?? k }))} value={value} onChange={onChange} />;
}
