import { describe, expect, it } from "vitest";
import { repositoryFile } from "./docs";

describe("repositoryFile", () => {
  it("links to the GitHub repository the console was built from", () => {
    expect(repositoryFile("docs/install.md#rerun-and-check", "https://github.com/someone/lcm-fork.git")).toBe(
      "https://github.com/someone/lcm-fork/blob/main/docs/install.md#rerun-and-check",
    );
    expect(repositoryFile("docs/cli.md", "https://github.com/someone/lcm/")).toBe("https://github.com/someone/lcm/blob/main/docs/cli.md");
    expect(repositoryFile("docs/cli.md", "git@github.com:someone/lcm.git")).toBe("https://github.com/someone/lcm/blob/main/docs/cli.md");
  });

  it("falls back to the upstream repository", () => {
    for (const repo of [undefined, "", "https://gitlab.com/someone/lcm.git", "https://token@github.com/someone/lcm.git"]) {
      expect(repositoryFile("docs/cli.md", repo)).toBe("https://github.com/ACaccel/LCM/blob/main/docs/cli.md");
    }
  });
});
