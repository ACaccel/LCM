import type { ReactNode } from "react";

/**
 * One setting or fact per row: its name, its value and either the one action
 * that changes it or, when it cannot be changed, the reason in words. Rows
 * sit in a flush `Card`.
 */
export function SettingRow({ label, value, action, unavailable }: { label: ReactNode; value: ReactNode; action?: ReactNode; unavailable?: ReactNode }) {
  return (
    <div className="ui-set">
      <div className="l">{label}</div>
      <div className="v">{value}</div>
      <div className="a">{unavailable ? <span className="why">{unavailable}</span> : action}</div>
    </div>
  );
}
