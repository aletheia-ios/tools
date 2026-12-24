import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import vectors from "@aletheia-ios/sdk/test-vectors/host-v2.json" with { type: "json" };
import { capture, cleanupRepos, scaffold, tempRepo } from "@test/repo";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { loadPackage } from "@/context";
import { hasJSC } from "@/lib/jsc";
import { CliError } from "@/lib/log";
import { check } from "./check";

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(cleanupRepos);

const NO_CONTENT = `
export default {
  search: async () => ({ items: [], next: null }),
  details: async () => ({}),
  chapters: async () => [],
};
`;

describe("check", () => {
  it("passes a fresh package and reports its capabilities and smoke counts", async () => {
    // arrange
    const repo = await tempRepo();
    const captured = capture();
    const pkg = await scaffold(repo, "demo");

    // act
    await check(repo, [pkg]);

    // assert
    expect(captured.err).toContainEqual(expect.stringMatching(/typescript is not installed/));
    expect(captured.out).toContainEqual(
      expect.stringMatching(
        /^demo: ok \[base\] - "Example Series", 0 results, 1 chapters, 2 pages$/,
      ),
    );
  });

  it("typechecks with the repository's tsc and fails on a type error", async () => {
    // arrange
    const repo = await tempRepo({ nodeModules: true });
    const captured = capture();
    const pkg = await scaffold(repo, "demo");
    await check(repo, [pkg]);
    await writeFile(
      join(pkg.dir, "src", "index.ts"),
      "const n: number = 'text';\nexport default n;\n",
    );

    // act
    const attempt = check(repo, [pkg]);

    // assert
    expect(captured.err).not.toContainEqual(expect.stringMatching(/typescript is not installed/));
    await expect(attempt).rejects.toThrow(CliError);
    await expect(attempt).rejects.toThrow(/TS2322/);
  });

  it("reports a missing icon", async () => {
    // arrange
    const repo = await tempRepo();
    capture();
    const pkg = await scaffold(repo, "demo");
    await rm(join(pkg.dir, "icon.svg"));

    // act
    const attempt = check(repo, [pkg]);

    // assert
    await expect(attempt).rejects.toThrow(/demo: no icon/);
  });

  it("skips the JavaScriptCore run when jsc is absent", async () => {
    // arrange
    const repo = await tempRepo();
    const captured = capture();
    const pkg = await scaffold(repo, "demo");
    vi.spyOn(process, "platform", "get");
    const jsc = await import("@/lib/jsc");
    vi.spyOn(jsc, "hasJSC").mockReturnValue(false);

    // act
    await check(repo, [pkg]);

    // assert
    expect(captured.err).toContainEqual(expect.stringMatching(/jsc shell not found/));
    expect(captured.out).not.toContainEqual(expect.stringMatching(/demo: ok/));
  });
});

describe.skipIf(!hasJSC())("check under JavaScriptCore", () => {
  it("names the missing required export", async () => {
    // arrange
    const repo = await tempRepo();
    capture();
    const pkg = await scaffold(repo, "demo");
    await writeFile(join(pkg.dir, "src", "index.ts"), NO_CONTENT);

    // act
    const attempt = check(repo, [pkg]);

    // assert
    await expect(attempt).rejects.toThrow(/demo: missing export content\(\)/);
  });

  it("reports a bundle that fails to evaluate", async () => {
    // arrange
    const repo = await tempRepo();
    capture();
    const pkg = await scaffold(repo, "demo");
    await writeFile(join(pkg.dir, "src", "index.ts"), "export default new TextEncoder();\n");

    // act
    const attempt = check(repo, [pkg]);

    // assert
    await expect(attempt).rejects.toThrow(/demo: main\.js failed to evaluate in JavaScriptCore/);
    await expect(attempt).rejects.toThrow(/TextEncoder/);
  });

  it("verifies exports only when there is no smoke fixture", async () => {
    // arrange
    const repo = await tempRepo();
    const captured = capture();
    const pkg = await scaffold(repo, "demo");
    await rm(join(pkg.dir, "fixtures", "smoke.json"));

    // act
    await check(repo, [pkg]);

    // assert
    expect(captured.err).toContainEqual(expect.stringMatching(/no fixtures\/smoke\.json/));
    expect(captured.out).toContainEqual("demo: ok [base]");
  });

  it("reports a smoke run that throws", async () => {
    // arrange
    const repo = await tempRepo();
    capture();
    const pkg = await scaffold(repo, "demo");
    await writeFile(join(pkg.dir, "fixtures", "catalogue.json"), JSON.stringify({ series: [] }));

    // act
    const attempt = check(repo, [pkg]);

    // assert
    await expect(attempt).rejects.toThrow(/demo: smoke failed in JavaScriptCore/);
    await expect(attempt).rejects.toThrow(/notFound: series/);
  });

  it("lists the optional exports and auth as capabilities", async () => {
    // arrange
    const repo = await tempRepo();
    const captured = capture();
    const pkg = await scaffold(repo, "demo");
    await writeFile(
      join(pkg.dir, "src", "index.ts"),
      `${NO_CONTENT.replace("chapters: async () => [],", 'chapters: async () => [],\n  content: async () => [],\n  pingURL: () => "https://example.com/ping",')}`,
    );
    await rm(join(pkg.dir, "fixtures", "smoke.json"));
    await writeFile(
      join(pkg.dir, "auth.json"),
      JSON.stringify({
        requirements: [{ cookie: "session" }],
        challengeURL: "https://example.com/login",
        userAgent: null,
        maneuver: "Log in, then come back",
        interactive: true,
      }),
    );

    // act
    await check(repo, [await loadPackage(repo, "demo")]);

    // assert
    expect(captured.out).toContainEqual("demo: ok [pingURL, auth]");
  });
});

/**
 * A source that fetches the shared vectors' MangaFire-style envelope as bytes, opens it with
 * the sdk's crypto and signs the vectors' targets, reporting both through its details title.
 */
const ENVELOPE = `
import { aesGcmDecrypt, hmacSha256, inflateRaw } from "@aletheia-ios/sdk/crypto";
import { fetchBytes } from "@aletheia-ios/sdk/host";
import type { Source } from "@aletheia-ios/sdk/types";
import { base64Encode, hexDecode, utf8Decode, utf8Encode } from "@aletheia-ios/sdk/utils";

const V = ${JSON.stringify({
  prefix: vectors.mangafire.prefix,
  hmacKeyHex: vectors.mangafire.hmacKeyHex,
  aesKeyHex: vectors.mangafire.aesKeyHex,
  sign: vectors.mangafire.sign.map(({ period, target }) => ({ period, target })),
})};

const source: Source = {
  async search() {
    return { items: [], next: null };
  },
  async details(slug) {
    const key = hexDecode(V.hmacKeyHex);
    const vrfs = V.sign.map((s) => {
      const mac = base64Encode(hmacSha256(key, utf8Encode(s.period + "\\n" + s.target)), { url: true });
      return V.prefix + "." + s.period + "." + mac.slice(0, 16);
    });
    const body = await fetchBytes({ url: "https://mangafire.example/api/envelope" });
    const plain = utf8Decode(inflateRaw(aesGcmDecrypt(hexDecode(V.aesKeyHex), body.slice(0, 12), body.slice(12))));
    const title: string = JSON.parse(plain).data[0].title;
    return {
      slug, title: JSON.stringify({ vrfs, title }), altTitles: [], synopsis: "", url: "https://mangafire.example/",
      classification: "Safe", publication: "Ongoing", covers: [], tags: [], authors: [],
    };
  },
  async chapters() {
    return [];
  },
  async content() {
    return [];
  },
};

export default source;
`;

/** Scaffolds a package running `ENVELOPE` against the envelope fixture at `minAppVersion`. */
async function envelopePackage(minAppVersion: string) {
  const repo = await tempRepo({ nodeModules: true });
  const pkg = await scaffold(repo, "demo");
  await writeFile(join(pkg.dir, "src", "index.ts"), ENVELOPE);
  const fixtures = [{ match: "/api/envelope", bodyBase64: vectors.mangafire.envelope.bodyBase64 }];
  await writeFile(join(pkg.dir, "fixtures", "smoke.json"), JSON.stringify(fixtures));
  const manifest = JSON.parse(await readFile(join(pkg.dir, "source.json"), "utf8"));
  await writeFile(join(pkg.dir, "source.json"), JSON.stringify({ ...manifest, minAppVersion }));
  return { repo, pkg: await loadPackage(repo, "demo") };
}

describe.skipIf(!hasJSC())("check with host v2", () => {
  it("opens the shared vectors' envelope as bytes and signs their targets under JavaScriptCore", async () => {
    // arrange
    const captured = capture();
    const { repo, pkg } = await envelopePackage("1.11.0");

    // act
    await check(repo, [pkg]);

    // assert
    const line = captured.out.find((entry) => entry.startsWith("demo: ok")) ?? "";
    const title = /- "(.*)", \d+ results/.exec(line)?.[1] ?? "null";
    expect(JSON.parse(title)).toEqual({
      vrfs: vectors.mangafire.sign.map((s) => s.vrf),
      title: JSON.parse(vectors.mangafire.envelope.plaintext).data[0].title,
    });
  }, 60_000);

  it("fails a package that uses a host feature above its minAppVersion", async () => {
    // arrange
    capture();
    const { repo, pkg } = await envelopePackage("1.4.0");

    // act
    const attempt = check(repo, [pkg]);

    // assert
    await expect(attempt).rejects.toThrow(
      /demo: uses fetchBytes \(host feature "bytes"\), which needs Aletheia 1\.11\.0 or newer, but minAppVersion is 1\.4\.0/,
    );
  }, 60_000);

  it("reports a fixture file that breaks the format", async () => {
    // arrange
    const repo = await tempRepo();
    capture();
    const pkg = await scaffold(repo, "demo");
    await writeFile(join(pkg.dir, "fixtures", "smoke.json"), JSON.stringify([{ match: "/a" }]));

    // act
    const attempt = check(repo, [pkg]);

    // assert
    await expect(attempt).rejects.toThrow(
      /demo: fixtures\/smoke\.json 0: needs exactly one of body and bodyBase64/,
    );
  });
});
