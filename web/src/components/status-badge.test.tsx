import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { s } from "../strings";
import { StatusBadge } from "./status-badge";

describe("StatusBadge", () => {
  it("names each object state with its word and tone", () => {
    const expected = { bad: s.ui.status.bad, warn: s.ui.status.warn, ok: s.ui.status.ok, info: s.ui.status.info, off: s.ui.status.off } as const;
    for (const [state, word] of Object.entries(expected)) {
      const view = render(<StatusBadge state={state as keyof typeof expected} />);
      const node = screen.getByText(word);
      expect(node.className).toContain(`status ${state}`);
      view.unmount();
    }
  });

  it("lets a state take its own word, such as maintenance for grey", () => {
    render(<StatusBadge state="off" label={s.ui.status.maintenance} />);
    expect(screen.getByText(s.ui.status.maintenance).className).toContain("off");
  });

  it("shows record outcomes in the same colors, an ended record with a check mark", () => {
    const tone = { succeeded: "ok", failed: "bad", waiting: "warn", running: "info", cancelled: "off", ended: "done" } as const;
    for (const [outcome, cls] of Object.entries(tone)) {
      const view = render(<StatusBadge outcome={outcome as keyof typeof tone} />);
      expect(screen.getByText(s.ui.status[outcome as keyof typeof tone]).className).toContain(`status ${cls}`);
      view.unmount();
    }
  });

  it("shows free text with a tone, and a pill variant", () => {
    render(<StatusBadge tone="ok" label="已授權" pill />);
    const node = screen.getByText("已授權");
    expect(node.className).toContain("status ok");
    expect(node.className).toContain("status-pill");
  });
});
