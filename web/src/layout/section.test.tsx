import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { SectionPage } from "./section";

describe("section page", () => {
  const tabs = [
    { id: "policies", label: "Policies" },
    { id: "runs", label: "Runs" },
  ];

  it("owns the heading, shows its actions beside it and marks the active tab", () => {
    render(
      <MemoryRouter initialEntries={["/automation/runs"]}>
        <SectionPage title="Automation" base="/automation" active="runs" tabs={tabs} actions={<button type="button">Create</button>}>
          <p>content</p>
        </SectionPage>
      </MemoryRouter>,
    );
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual(["Automation"]);
    expect(screen.getByRole("button", { name: "Create" })).toBeTruthy();
    expect(screen.getByText("content")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Runs" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("link", { name: "Policies" }).getAttribute("href")).toBe("/automation/policies");
  });

  it("carries a shared query string to every tab link", () => {
    render(
      <MemoryRouter initialEntries={["/history/audit"]}>
        <SectionPage title="History" base="/history" active="runs" tabs={tabs} search="?range=7d">
          <p>content</p>
        </SectionPage>
      </MemoryRouter>,
    );
    expect(screen.getByRole("link", { name: "Policies" }).getAttribute("href")).toBe("/history/policies?range=7d");
  });
});
