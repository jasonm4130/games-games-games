import { describe, expect, it } from "vitest";

import { chosenGoblinMode, initialGoblinMode } from "./goblinMode";

function browser(opts: { search?: string; touch?: boolean; connection?: object }): Window {
  return {
    location: { search: opts.search ?? "" },
    navigator: { connection: opts.connection },
    matchMedia: () => ({ matches: opts.touch ?? false }),
  } as unknown as Window;
}

describe("chosenGoblinMode", () => {
  it("reads only a deliberate choice, never the device or network", () => {
    expect(chosenGoblinMode(browser({ search: "?goblin=3d", touch: true }))).toBe("3d");
    expect(chosenGoblinMode(browser({ touch: true }))).toBeNull();
    expect(chosenGoblinMode(browser({ search: "?goblin=4d" }))).toBeNull();
  });
});

describe("initialGoblinMode", () => {
  it.each([
    ["a desktop that reports no network details", {}, "3d"],
    ["a desktop on a fast connection", { connection: { effectiveType: "4g" } }, "3d"],
    ["a slow connection", { connection: { effectiveType: "3g" } }, "25d"],
    ["data saver", { connection: { effectiveType: "4g", saveData: true } }, "25d"],
    ["mobile data", { connection: { effectiveType: "4g", type: "cellular" } }, "25d"],
    ["a phone or tablet", { touch: true }, "25d"],
    ["a phone that asked for 3D", { touch: true, search: "?goblin=3d" }, "3d"],
    ["a desktop that asked for 2.5D", { search: "?goblin=25d" }, "25d"],
  ] as const)("%s", (_name, opts, mode) => {
    expect(initialGoblinMode(browser(opts))).toBe(mode);
  });
});
