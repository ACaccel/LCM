import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { PageHead } from "../components/ui";
import { SectionPage } from "./section";

describe("section page", () => {
  it("owns the heading and keeps only the actions of the embedded page", () => {
    render(
      <MemoryRouter initialEntries={["/automation/runs"]}>
        <SectionPage
          title="Automation"
          base="/automation"
          active="runs"
          tabs={[
            { id: "policies", label: "Policies" },
            { id: "runs", label: "Runs" },
          ]}
        >
          <PageHead title="Runs">
            <button type="button">Create</button>
          </PageHead>
        </SectionPage>
      </MemoryRouter>,
    );
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual(["Automation"]);
    expect(screen.getByRole("button", { name: "Create" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Runs" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("link", { name: "Policies" }).getAttribute("href")).toBe("/automation/policies");
  });
});
