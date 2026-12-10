// Test fixtures (src/testing/) are made-up data. Tests may use them; app code outside the demo
// must never import them, so nothing made up can reach a live page.

import { describe, expect, it } from "vitest";

const sources = import.meta.glob("/src/**/*.{ts,tsx}", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const isTest = (file: string) => /\.test\.tsx?$/.test(file) || file === "/src/setupTests.ts";
const isDemo = (file: string) => file.startsWith("/src/demo/");
const isFixture = (file: string) => file.startsWith("/src/testing/");

/** Every module a source names: static and type imports, re-exports, import() and require(). */
function specifiersOf(source: string): string[] {
  const patterns = [
    /\bfrom\s+["']([^"']+)["']/g,
    /\bimport\s+["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  return patterns.flatMap((pattern) => [...source.matchAll(pattern)].map((match) => match[1]!));
}

/** The fixture imports in one file, as "file → specifier". */
function fixtureImports(file: string, source: string): string[] {
  return specifiersOf(source)
    .filter((specifier) => {
      const resolved = specifier.startsWith(".")
        ? new URL(specifier, `file://${file}`).pathname
        : specifier;
      return isFixture(resolved) || /fixture/i.test(specifier);
    })
    .map((specifier) => `${file} → ${specifier}`);
}

describe("test fixtures stay in tests", () => {
  it("sees the app's sources and the fixtures it guards", () => {
    const files = Object.keys(sources);
    expect(files).toContain("/src/App.tsx");
    expect(files).toContain("/src/views/FiltersView.tsx");
    expect(files.filter(isFixture)).toContain("/src/testing/historyFixture.ts");
  });

  it("no app code outside the demo imports a test fixture", () => {
    const appFiles = Object.entries(sources).filter(
      ([file]) => !isTest(file) && !isDemo(file) && !isFixture(file),
    );
    expect(appFiles.length).toBeGreaterThan(20);
    expect(appFiles.flatMap(([file, source]) => fixtureImports(file, source))).toEqual([]);
  });

  it("would catch a fixture import in any of its forms", () => {
    const file = "/src/views/Example.tsx";
    for (const line of [
      'import { LEDGER } from "../testing/historyFixture.js";',
      'import type { Thing } from "../testing/historyFixture.js";',
      'export { LEDGER } from "../testing/historyFixture.js";',
      'const fixture = await import("../testing/historyFixture.js");',
      'import data from "./open-position.fixture.json";',
    ]) {
      expect(fixtureImports(file, line)).toHaveLength(1);
    }
    expect(fixtureImports(file, 'import { formatDay } from "../format.js";')).toEqual([]);
  });
});
