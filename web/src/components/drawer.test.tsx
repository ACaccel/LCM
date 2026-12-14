import { fireEvent, render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider, useLocation } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { s } from "../strings";
import { Drawer, useDrawerParam } from "./drawer";

function Page() {
  const { value, open, show, close } = useDrawerParam("run");
  const { search } = useLocation();
  return (
    <div>
      <p data-testid="search">{search}</p>
      <button type="button" onClick={() => show("run-2")}>
        open second
      </button>
      {open && (
        <Drawer title={`Run ${value}`} onClose={close} onPrevious={() => show("prev")} onNext={() => show("next")} footer={<button type="button">act</button>}>
          body of {value}
        </Drawer>
      )}
      <input aria-label="note" />
    </div>
  );
}

function setup(entry: string) {
  const router = createMemoryRouter([{ path: "*", element: <Page /> }], { initialEntries: [entry] });
  render(<RouterProvider router={router} />);
}

describe("useDrawerParam and Drawer", () => {
  it("reopens the record named by the URL and keeps the other parameters", () => {
    setup("/runs?status=failed&run=run-1");
    expect(screen.getByRole("complementary", { name: "Run run-1" })).toBeTruthy();
    expect(screen.getByText(/body of run-1/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "open second" }));
    expect(screen.getByTestId("search").textContent).toBe("?status=failed&run=run-2");
  });

  it("is closed without the parameter, and the close button removes only that parameter", () => {
    setup("/runs?status=failed");
    expect(screen.queryByRole("complementary")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "open second" }));
    expect(screen.getByRole("complementary")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: s.ui.drawer.close }));
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(screen.getByTestId("search").textContent).toBe("?status=failed");
  });

  it("closes on Escape", () => {
    setup("/runs?run=run-1");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(screen.getByTestId("search").textContent).toBe("");
  });

  it("steps to the previous and next record with the arrow keys, but not while typing", () => {
    setup("/runs?run=run-1");
    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(screen.getByTestId("search").textContent).toBe("?run=next");
    fireEvent.keyDown(window, { key: "ArrowUp" });
    expect(screen.getByTestId("search").textContent).toBe("?run=prev");
    const input = screen.getByLabelText("note");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getByTestId("search").textContent).toBe("?run=prev");
  });

  it("ignores Escape while a modal dialog is open over it", () => {
    const onClose = vi.fn();
    render(
      <div>
        <div role="dialog" aria-modal="true" />
        <Drawer title="T" onClose={onClose}>
          x
        </Drawer>
      </div>,
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("shows the key hint only when the page can step through records", () => {
    const view = render(
      <Drawer title="T" onClose={() => undefined}>
        x
      </Drawer>,
    );
    expect(screen.queryByText(s.ui.drawer.navHint)).toBeNull();
    view.rerender(
      <Drawer title="T" onClose={() => undefined} onNext={() => undefined}>
        x
      </Drawer>,
    );
    expect(screen.getByText(s.ui.drawer.navHint)).toBeTruthy();
  });
});
