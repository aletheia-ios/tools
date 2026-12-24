import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import process from "node:process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type LiveHost, liveSource } from "./live-host";

// one server reached as two hosts: 127.0.0.1 plays the site and localhost another declared host
let server: Server;
let origin: string;
let other: string;

// each path's answer; the rest echo what the request carried
const PAGE = `<html><head><script>window.fromPage = "page";</script></head><body><img src="/echo">
  <script>setTimeout(function () { window.late = { n: 2 }; }, 150);</script></body></html>`;

beforeAll(async () => {
  server = createServer((request, response) => {
    const path = request.url ?? "/";
    if (path.startsWith("/hop")) {
      response.writeHead(302, { location: `${other}/echo` });
      response.end();
      return;
    }
    if (path === "/bounce") {
      response.writeHead(302, { location: "/page" });
      response.end();
      return;
    }
    if (path === "/raw") {
      response.writeHead(200, { date: new Date(Date.now() + 3_600_000).toUTCString() });
      response.end(Buffer.from([0, 255, 1, 128]));
      return;
    }
    if (path === "/page") {
      response.writeHead(200, { "content-type": "text/html" });
      response.end(PAGE);
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ path, headers: request.headers }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  origin = `http://127.0.0.1:${port}`;
  other = `http://localhost:${port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

/** A bundle whose `search` runs `body` and hands back what it resolves with as the only item. */
function probing(body: string): string {
  return `globalThis.__source = { search: function (q, ctx) { return (${body})(ctx); } };`;
}

/** Runs a probing bundle's `search` under the live host and returns what it resolved with. */
async function run(
  body: string,
  hosts = ["127.0.0.1", "localhost"],
  extra: Omit<LiveHost, "hosts"> = { baseURL: origin },
): Promise<unknown> {
  const { source, close } = liveSource(probing(body), { hosts, ...extra });
  try {
    return await search(source);
  } finally {
    await close();
  }
}

/** Calls `search` the way `live` does. */
function search(source: ReturnType<typeof liveSource>["source"]) {
  return source.search(
    { text: "", filters: [], sort: null, cursor: null, route: null },
    {
      settings: {},
    },
  );
}

describe("liveSource", () => {
  it("fetches through the network with the live user agent", async () => {
    // act
    const echo = (await run(
      `function () { return __host.fetch({ url: "${origin}/echo" }).then(function (r) { return JSON.parse(r.text); }); }`,
    )) as { path: string; headers: Record<string, string> };

    // assert
    expect(echo.path).toBe("/echo");
    expect(echo.headers["user-agent"]).toBe("aletheia-tools live");
  });

  it("leaves out the globals the app's JSContext lacks", async () => {
    // act
    const types = await run(
      "function () { return Promise.resolve([typeof atob, typeof btoa, typeof TextEncoder, typeof URL, typeof fetch]); }",
    );

    // assert
    expect(types).toEqual(["undefined", "undefined", "undefined", "undefined", "undefined"]);
  });

  it("sends the manifest's api headers under the script's own", async () => {
    // act
    const echo = (await run(
      `function () { return __host.fetch({ url: "${origin}/echo", headers: { "x-b": "script" } }).then(function (r) { return JSON.parse(r.text); }); }`,
      undefined,
      { headers: { "X-A": "manifest", "X-B": "manifest" } },
    )) as { headers: Record<string, string> };

    // assert
    expect(echo.headers["x-a"]).toBe("manifest");
    expect(echo.headers["x-b"]).toBe("script");
  });

  it("refuses a host the manifest does not declare", async () => {
    // act
    const attempt = run(`function () { return __host.fetch({ url: "${origin}/echo" }); }`, [
      "example.com",
    ]);

    // assert
    await expect(attempt).rejects.toThrow(/127\.0\.0\.1/);
  });
});

describe("liveSource host v2", () => {
  it("hands back the network's raw bytes and follows the base host's Date for now()", async () => {
    // act
    const out = (await run(`function () {
      var before = __host.now();
      return __host.fetch({ url: "${origin}/raw", responseType: "bytes" }).then(function (r) {
        return [r.bytes instanceof Uint8Array, Array.from(r.bytes), r.text, __host.now() - before];
      });
    }`)) as [boolean, number[], string, number];

    // assert
    expect(out.slice(0, 3)).toEqual([true, [0, 255, 1, 128], ""]);
    expect(out[3]).toBeGreaterThan(3_590_000);
    expect(out[3]).toBeLessThan(3_610_000);
  });

  it("rejects an undeclared host as forbiddenHost before sending anything", async () => {
    // act
    const code = await run(
      `function () { return __host.fetch({ url: "${origin}/echo" }).catch(function (e) { return [e.code, e.message, e instanceof Error]; }); }`,
      ["example.com"],
      {},
    );

    // assert
    expect(code).toEqual(["forbiddenHost", "127.0.0.1", true]);
  });
});

// Chromium comes from `pnpm exec playwright-core install chromium-headless-shell`
const { chromium } = await import("playwright-core");
const chromiumReady = await chromium.launch({ headless: true }).then(
  async (browser) => {
    await browser.close();
    return true;
  },
  () => false,
);

// skipped only on a machine without Chromium; on CI a missing browser fails instead, since a
// quiet skip there drops coverage below the gate (it cost the v0.10.0 publish)
describe.skipIf(!(chromiumReady || process.env.CI))("liveSource web.evaluate in Chromium", () => {
  /** Runs one evaluate under a live host declaring only 127.0.0.1, its failure as [code, message]. */
  function evaluate(target: string, options: string): Promise<unknown> {
    return run(
      `function () {
        return __host.web.evaluate(${target}, ${options})
          .catch(function (e) { return [e.code, e.message]; });
      }`,
      ["127.0.0.1"],
    );
  }

  it("runs inject as an async body at document start and resolves with its awaited return", async () => {
    // act
    const value = await evaluate(
      `{ url: "${origin}/page" }`,
      `{ inject: "var seen = typeof window.fromPage; await new Promise(function (r) { setTimeout(r, 300); }); return { seen: seen, page: window.fromPage, local: typeof window.seen };" }`,
    );

    // assert
    expect(value).toEqual({ seen: "undefined", page: "page", local: "undefined" });
  }, 30_000);

  it("polls until in the page's own world", async () => {
    // act
    const value = await evaluate(
      `{ url: "${origin}/page" }`,
      `{ inject: "window.hooked = 1;", until: "window.late && { n: window.late.n, hooked: window.hooked }" }`,
    );

    // assert
    expect(value).toEqual({ n: 2, hooked: 1 });
  }, 30_000);

  it("serves an html target as its baseURL's document", async () => {
    // act
    const value = await evaluate(
      `{ html: "<p id=x>from html</p>", baseURL: "${origin}/virtual" }`,
      `{ inject: "await new Promise(function (r) { addEventListener('DOMContentLoaded', r); }); return [location.href, document.getElementById('x').textContent];" }`,
    );

    // assert
    expect(value).toEqual([`${origin}/virtual`, "from html"]);
  }, 30_000);

  it("blocks the page navigating its main frame to an undeclared host", async () => {
    // act
    const value = await evaluate(
      `{ url: "${origin}/page" }`,
      `{ inject: "location.href = '${other}/elsewhere';", until: "false" }`,
    );

    // assert
    expect(value).toEqual(["forbiddenHost", "localhost"]);
  }, 30_000);

  it("follows a main-frame redirect on a declared host", async () => {
    // act
    const value = await evaluate(
      `{ url: "${origin}/bounce" }`,
      `{ inject: "", until: "window.fromPage && location.pathname" }`,
    );

    // assert
    expect(value).toBe("/page");
  }, 30_000);

  it("blocks a main frame sent to an undeclared host", async () => {
    // act
    const value = await evaluate(
      `{ url: "${origin}/hop" }`,
      `{ inject: "return 1;", until: "false" }`,
    );

    // assert
    expect(value).toEqual(["forbiddenHost", "localhost"]);
  }, 30_000);

  it("rejects timedOut when until never holds, and parse when inject throws or does not compile", async () => {
    // act
    const results = await Promise.all([
      evaluate(`{ url: "${origin}/page" }`, `{ inject: "", until: "false", timeout: 500 }`),
      evaluate(`{ url: "${origin}/page" }`, `{ inject: "throw new Error('boom');" }`),
      evaluate(`{ url: "${origin}/page" }`, `{ inject: "return (;" }`),
    ]);

    // assert
    expect(results[0]).toEqual(["timedOut", "page did not answer in 500 ms"]);
    expect(results[1]).toEqual(["parse", expect.stringContaining("boom")]);
    expect(results[2]).toEqual(["parse", expect.stringContaining("inject did not compile")]);
  }, 30_000);
});
