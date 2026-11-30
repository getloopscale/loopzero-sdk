import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The published `bin` path and the build's entry name are written in two files. When they
 * disagreed, the package installed a command that pointed at a file the build never emitted.
 */
describe("the bin declared in package.json", () => {
  it("names a file the tsup build emits", () => {
    const manifest = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    ) as { bin: Record<string, string> };
    const config = readFileSync(new URL("../tsup.config.ts", import.meta.url), "utf8");
    const entries = [...config.matchAll(/"(bin\/[^"]+)":\s*"src\//g)].map((m) => m[1]);

    expect(entries.length).toBeGreaterThan(0);
    for (const target of Object.values(manifest.bin)) {
      expect(entries.map((entry) => `./dist/${entry}.js`)).toContain(target);
    }
  });
});
