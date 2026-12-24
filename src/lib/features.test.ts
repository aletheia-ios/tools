import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { above, featureProblems, hostFeatures } from "./features";

/** Writes each file under a fresh directory and returns their paths. */
function files(contents: Record<string, string>): string[] {
  const dir = mkdtempSync(join(tmpdir(), "aletheia-features-"));
  return Object.entries(contents).map(([name, text]) => {
    const path = join(dir, name);
    writeFileSync(path, text);
    return path;
  });
}

describe("hostFeatures", () => {
  it("finds each wrapper import, a renamed one included, and nothing a type or comment says", () => {
    // arrange
    const paths = files({
      "a.ts": `import { fetchBytes, store as kv, type Element } from "@aletheia-ios/sdk/host";
        // import { now } from "@aletheia-ios/sdk/host"
        /** responseType: "bytes" */
        export const go = () => [fetchBytes, kv];
        export type E = Element;`,
      "b.js": `import * as h from "@aletheia-ios/sdk/host";
        export const page = () => h.evaluatePage({ url: "https://a.example/" }, { inject: "" });`,
      "c.ts": `export const req = { url: "https://a.example/", responseType: "bytes" };
        export const t = () => __host.now?.() ?? __host.web;`,
      "data.json": `{ "responseType": "bytes" }`,
    });

    // act
    const uses = hostFeatures([...paths, "/repo/node_modules/@aletheia-ios/sdk/dist/host.js"]);

    // assert
    expect(uses).toEqual([
      { feature: "bytes", via: "fetchBytes" },
      { feature: "store", via: "store" },
      { feature: "web", via: "h.evaluatePage" },
      { feature: "bytes", via: 'responseType: "bytes"' },
      { feature: "now", via: "__host.now" },
      { feature: "web", via: "__host.web" },
    ]);
  });

  it("ignores an import that is never used, as the bundle drops it", () => {
    // arrange
    const paths = files({ "a.ts": `import { now } from "@aletheia-ios/sdk/host";\nexport {};` });

    // act
    const uses = hostFeatures(paths);

    // assert
    expect(uses).toEqual([]);
  });
});

describe("hostFeatures by file kind", () => {
  it("reads .mjs, .cts and .tsx sources too", () => {
    // arrange
    const paths = files({
      "a.mjs": "export const s = () => __host.store;",
      "b.cts": "export const n = (): unknown => __host.now;",
      "c.tsx": "export const w = () => __host.web;",
      "notes.txt": "__host.store",
    });

    // act
    const features = hostFeatures(paths).map((use) => use.feature);

    // assert
    expect(features).toEqual(["store", "now", "web"]);
  });
});

describe("above", () => {
  it("compares dotted versions part by part", () => {
    // act
    const results = [above("1.11.0", "1.4.0"), above("1.11.0", "1.11"), above("1.10.9", "1.11.0")];

    // assert
    expect(results).toEqual([true, false, false]);
  });
});

describe("featureProblems", () => {
  it("names each feature above minAppVersion once, and passes one the app has", () => {
    // arrange
    const uses = [
      { feature: "bytes" as const, via: "fetchBytes" },
      { feature: "bytes" as const, via: 'responseType: "bytes"' },
    ];

    // act
    const old = featureProblems("demo", "1.4.0", uses);
    const current = featureProblems("demo", "1.11.0", uses);

    // assert
    expect(old).toEqual([
      'demo: uses fetchBytes (host feature "bytes"), which needs Aletheia 1.11.0 or newer, but minAppVersion is 1.4.0',
    ]);
    expect(current).toEqual([]);
  });
});
