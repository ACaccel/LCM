import { describe, expect, it } from "vitest";
import { canPlan, emptyForm, lines, toDraft } from "./onboarding";

describe("toDraft", () => {
  it("sends only what the managed kind uses and lets the server default the rest", () => {
    const f = { ...emptyForm("managed"), name: " blog ", repository: "https://git.example/blog.git", build: "npm run build", start: "bin/server", port: "8080", backupPaths: "uploads\n\n  data \n", publish: true, routePrefix: "/blog/", units: "ignored" };
    expect(toDraft(f)).toEqual({
      kind: "managed",
      name: "blog",
      repository: "https://git.example/blog.git",
      branch: "main",
      build: "npm run build",
      artifact: ".",
      start: "bin/server",
      port: 8080,
      backupPaths: ["uploads", "data"],
      routePrefix: "/blog/",
    });
  });

  it("publishes a directory instead of a start file for a static service", () => {
    const f = { ...emptyForm("managed"), name: "docs", repository: "r", build: "b", delivery: "static" as const, start: "left over", publishDir: "dist" };
    const d = toDraft(f);
    expect(d.publishDir).toBe("dist");
    expect(d.start).toBeUndefined();
  });

  it("drops the route when it is not published and a port that is not a number", () => {
    const f = { ...emptyForm("existing"), name: "api", unit: "api.service", port: "80x", routePrefix: "/api/" };
    expect(toDraft(f)).toEqual({ kind: "existing", name: "api", adapter: "systemd", unit: "api.service", scope: "system" });
  });

  it("keeps the container of a docker service and not the unit", () => {
    const f = { ...emptyForm("existing"), name: "cache", adapter: "docker" as const, unit: "x.service", container: "cache" };
    expect(toDraft(f)).toEqual({ kind: "existing", name: "cache", adapter: "docker", container: "cache" });
  });

  it("offers each kind only its own optional items", () => {
    expect(toDraft({ ...emptyForm("machine"), name: "host", items: ["security", "reboot"], units: "nginx.service", journal: true })).toEqual({
      kind: "machine",
      name: "host",
      units: ["nginx.service"],
      journal: true,
      items: ["security"],
    });
    // Another machine is only observed: no power item, and the draft says it is remote.
    expect(toDraft({ ...emptyForm("machine"), remote: true, name: "edge", items: ["security", "power"] })).toEqual({ kind: "machine", name: "edge", remote: true, items: ["security"] });
    expect(toDraft({ ...emptyForm("router"), name: "gw", items: ["reboot", "power"], address: "192.168.31.1" })).toEqual({ kind: "router", name: "gw", address: "192.168.31.1", items: ["reboot"] });
  });
});

describe("canPlan", () => {
  it("asks for the fields no default can replace", () => {
    expect(canPlan(emptyForm("machine"))).toBe(false);
    expect(canPlan({ ...emptyForm("machine"), name: "host" })).toBe(true);
    const managed = { ...emptyForm("managed"), name: "a", repository: "r", build: "b" };
    expect(canPlan(managed)).toBe(false);
    expect(canPlan({ ...managed, start: "bin/a" })).toBe(true);
    expect(canPlan({ ...managed, delivery: "static" })).toBe(false);
    expect(canPlan({ ...emptyForm("external"), name: "x", checkAddress: "10.0.0.1:22" })).toBe(true);
    expect(canPlan({ ...emptyForm("existing"), name: "x", adapter: "docker" })).toBe(false);
  });
});

describe("lines", () => {
  it("trims entries and drops blanks", () => {
    expect(lines(" a \n\n b\n")).toEqual(["a", "b"]);
  });
});
