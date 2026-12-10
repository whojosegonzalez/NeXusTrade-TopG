import { describe, expect, it } from "vitest";

// Every source file, as text. Vite resolves this at transform time; no file system access.
const sources = import.meta.glob<string>("/src/**/*.{ts,tsx}", {
  query: "?raw",
  import: "default",
  eager: true,
});

const isTest = (path: string) => /\.test\.tsx?$/.test(path) || path === "/src/setupTests.ts";
const isDemo = (path: string) => path.startsWith("/src/demo/");

/** Import specifiers in a file: static, re-exports and dynamic. */
function importsOf(source: string): string[] {
  const specifiers: string[] = [];
  const patterns = [/\bfrom\s+["']([^"']+)["']/g, /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) specifiers.push(match[1]!);
  }
  return specifiers;
}

describe("demo mode stays out of the live app", () => {
  it("finds the app's source files", () => {
    expect(Object.keys(sources)).toContain("/src/main.tsx");
    expect(Object.keys(sources)).toContain("/src/App.tsx");
    expect(Object.keys(sources)).toContain("/src/demo/DemoApp.tsx");
  });

  it("is imported by nothing outside src/demo except main.tsx", () => {
    const importers = Object.entries(sources)
      .filter(([path]) => !isTest(path) && !isDemo(path))
      .filter(([, source]) => importsOf(source).some((specifier) => /(^|\/)demo\//.test(specifier)))
      .map(([path]) => path);
    expect(importers).toEqual(["/src/main.tsx"]);
  });

  it("is reached from main.tsx only by a dynamic import behind the DEV and ?demo check", () => {
    const main = sources["/src/main.tsx"]!;
    const demoImports = importsOf(main).filter((specifier) => specifier.includes("demo/"));
    expect(demoImports).toEqual(["./demo/DemoApp.js"]);
    // No static import: the only reference is `import("./demo/DemoApp.js")`.
    expect(main).not.toMatch(/\bfrom\s+["'][^"']*demo\//);
    // The dynamic import sits directly inside the guard, which a production build folds to
    // `if (false && …)` and drops along with the import.
    expect(main).toMatch(
      /if \(import\.meta\.env\.DEV && new URLSearchParams\(window\.location\.search\)\.has\("demo"\)\) \{\s*void import\("\.\/demo\/DemoApp\.js"\)/,
    );
  });

  it("makes no network calls from demo code", () => {
    const demoSources = Object.entries(sources).filter(([path]) => isDemo(path) && !isTest(path));
    expect(demoSources.length).toBeGreaterThan(3);
    for (const [path, source] of demoSources) {
      expect({ path, fetch: /\bfetch\s*\(/.test(source) }).toEqual({ path, fetch: false });
      expect({ path, xhr: /XMLHttpRequest|sendBeacon|WebSocket|EventSource/.test(source) }).toEqual(
        { path, xhr: false },
      );
      // Demo code imports only React, shared types and the app's own modules.
      for (const specifier of importsOf(source)) {
        expect(specifier).toMatch(/^(\.{1,2}\/|react$|react-dom\/client$|@nexustrade\/shared$)/);
      }
    }
  });
});
