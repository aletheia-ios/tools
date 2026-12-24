import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { liveSource } from "./live-host";

// one server reached as two hosts: 127.0.0.1 plays the site and localhost another declared host
let server: Server;
let origin: string;
let other: string;

beforeAll(async () => {
  server = createServer((request, response) => {
    const path = request.url ?? "/";
    if (path.startsWith("/hop")) {
      response.writeHead(302, { location: `${other}/echo` });
      response.end();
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
  headers: Record<string, string> = {},
): Promise<unknown> {
  const source = liveSource(probing(body), hosts, headers);
  return await source.search(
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
      { "X-A": "manifest", "X-B": "manifest" },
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
