import process from "node:process";
import { describe, expect, it } from "vitest";
import { exportsOf, hasJSC, smoke } from "./jsc";

const BASE = `
  globalThis.__source = {
    search: function () { return Promise.resolve({ items: [{ slug: "a" }], next: null }); },
    details: function () {
      return __host.fetch({ url: "https://example.com/api/series" })
        .then(function (r) { return { title: JSON.parse(r.text).title }; });
    },
    chapters: function () { return Promise.resolve([{ slug: "c" }]); },
    content: function () { return Promise.resolve([{ index: 0, url: "https://example.com/1.png" }]); },
    pingURL: function () { return "https://example.com/ping"; },
  };
`;

describe("hasJSC", () => {
  it("finds the jsc shell on macOS", () => {
    // arrange
    const macOS = process.platform === "darwin";

    // act
    const present = hasJSC();

    // assert
    expect(present).toBe(macOS);
  });
});

describe.skipIf(!hasJSC())("exportsOf", () => {
  it("reports the type of every contract method", () => {
    // arrange
    const bundle = BASE;

    // act
    const run = exportsOf(bundle);

    // assert
    expect(run.ok).toBe(true);
    expect(run.result).toMatchObject({
      search: "function",
      details: "function",
      chapters: "function",
      content: "function",
      comments: "undefined",
      pingURL: "function",
    });
  });

  it("leaves out the globals the app's JSContext lacks, the shell's own included", () => {
    // arrange
    const names = ["atob", "btoa", "setTimeout", "print", "readFile", "load", "performance"];
    const bundle = `${BASE}
      var leaked = ${JSON.stringify(names)}.filter(function (n) { return typeof globalThis[n] !== "undefined"; });
      if (leaked.length > 0) throw new Error("leaked " + leaked.join(", "));`;

    // act
    const run = exportsOf(bundle);

    // assert
    expect(run.output).not.toMatch(/leaked/);
    expect(run.ok).toBe(true);
  });

  it("fails when the bundle throws while loading", () => {
    // arrange
    const bundle = 'throw new Error("no TextEncoder here");';

    // act
    const run = exportsOf(bundle);

    // assert
    expect(run.ok).toBe(false);
    expect(run.result).toBeNull();
    expect(run.output).toMatch(/no TextEncoder here/);
  });
});

describe.skipIf(!hasJSC())("smoke", () => {
  it("answers fetches from fixtures and collects the four calls", () => {
    // arrange
    const fixtures = [{ match: "/api/series", body: { title: "Fixture Title" } }];

    // act
    const run = smoke(BASE, fixtures);

    // assert
    expect(run.ok).toBe(true);
    expect(run.result?.details.title).toBe("Fixture Title");
    expect(run.result?.search.items).toHaveLength(1);
    expect(run.result?.chapters).toHaveLength(1);
    expect(run.result?.content).toHaveLength(1);
  });

  it("fails with the rejection when no fixture matches", () => {
    // arrange
    const fixtures = [{ match: "/other", body: {} }];

    // act
    const run = smoke(BASE, fixtures);

    // assert
    expect(run.ok).toBe(false);
    expect(run.output).toMatch(/no fixture for https:\/\/example.com\/api\/series/);
  });
});

/** A bundle whose `details` runs `body` and reports what it resolved with as the title. */
function reporting(body: string): string {
  return `
    globalThis.__source = {
      search: function () { return Promise.resolve({ items: [], next: null }); },
      details: function () {
        return (${body})().then(function (out) { return { title: JSON.stringify(out) }; });
      },
      chapters: function () { return Promise.resolve([]); },
      content: function () { return Promise.resolve([]); },
    };
  `;
}

describe.skipIf(!hasJSC())("smoke with host v2 fixtures", () => {
  it("answers a retry with a used-up 403 then a 200, headers lower-cased", () => {
    // arrange
    const fixtures = [
      {
        match: "/api",
        status: 403,
        headers: { "X-Enc": "0" },
        body: { code: "retired" },
        times: 1,
      },
      { match: "/api", headers: { "x-enc": "1" }, body: "fresh" },
    ];
    const body = `function () {
      var get = function () { return __host.fetch({ url: "https://example.com/api" }); };
      return Promise.all([get(), get(), get()]).then(function (rs) {
        return rs.map(function (r) { return [r.status, r.headers["x-enc"], r.text]; });
      });
    }`;

    // act
    const run = smoke(reporting(body), fixtures);

    // assert
    expect(run.output).not.toMatch(/ERROR/);
    expect(JSON.parse(run.result?.details.title ?? "null")).toEqual([
      [403, "0", '{"code":"retired"}'],
      [200, "1", "fresh"],
      [200, "1", "fresh"],
    ]);
  });

  it("hands back a Uint8Array for bytes, from bodyBase64 or a text body", () => {
    // arrange
    const fixtures = [
      { match: "/raw", bodyBase64: "AP8B" },
      { match: "/text", body: "é" },
    ];
    const body = `function () {
      var get = function (path) {
        return __host.fetch({ url: "https://example.com" + path, responseType: "bytes" });
      };
      return Promise.all([get("/raw"), get("/text")]).then(function (rs) {
        return rs.map(function (r) { return [r.bytes instanceof Uint8Array, Array.from(r.bytes), r.text]; });
      });
    }`;

    // act
    const run = smoke(reporting(body), fixtures);

    // assert
    expect(JSON.parse(run.result?.details.title ?? "null")).toEqual([
      [true, [0, 255, 1], ""],
      [true, [0xc3, 0xa9], ""],
    ]);
  });

  it("answers web.evaluate from a page fixture by url or baseURL, then rejects timedOut", () => {
    // arrange
    const fixtures = [
      { web: "https://example.com/", value: { token: "t" }, times: 1 },
      { web: "https://html.example/", value: [1] },
    ];
    const body = `function () {
      var page = function (target) { return __host.web.evaluate(target, { inject: "not even js (" }); };
      var out = [];
      return page({ url: "https://example.com/read" })
        .then(function (v) { out.push(v); return page({ html: "<p>", baseURL: "https://html.example/" }); })
        .then(function (v) { out.push(v); return page({ url: "https://example.com/read" }); })
        .catch(function (e) { out.push(e.code); return out; });
    }`;

    // act
    const run = smoke(reporting(body), fixtures);

    // assert
    expect(JSON.parse(run.result?.details.title ?? "null")).toEqual([
      { token: "t" },
      [1],
      "timedOut",
    ]);
  });

  it("keeps the store in memory and starts now() at the device clock", () => {
    // arrange
    const body = `function () {
      __host.store.set("k", "v", 60);
      var big = "";
      for (var i = 0; i < 129; i++) big += "a";
      var code = null;
      try { __host.store.set(big, "v"); } catch (e) { code = e.code; }
      return Promise.resolve([__host.store.get("k"), __host.store.get("missing"), code, __host.now()]);
    }`;
    const before = Date.now();

    // act
    const run = smoke(reporting(body), []);

    // assert
    const [value, missing, code, now] = JSON.parse(run.result?.details.title ?? "[]") as unknown[];
    expect([value, missing, code]).toEqual(["v", null, "parse"]);
    expect(Number.isInteger(now)).toBe(true);
    expect(now as number).toBeGreaterThanOrEqual(before - 1000);
  });
});
