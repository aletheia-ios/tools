import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { SourceManifest } from "@aletheia-ios/sdk/types";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  candidates,
  choose,
  declaredHosts,
  declares,
  follow,
  type Health,
  HostRefusal,
  probe,
  scriptHeaders,
  withBase,
} from "./mirrors";

// one server, reached as two hosts: 127.0.0.1 plays the site and localhost the place it moved to
let server: Server;
let port: number;
const seen: {
  method: string;
  url: string;
  body: string;
  headers: IncomingMessage["headers"];
}[] = [];

function respond(request: IncomingMessage, response: ServerResponse, body: string): void {
  seen.push({
    method: request.method ?? "",
    url: request.url ?? "",
    body,
    headers: request.headers,
  });
  const route = new URL(request.url ?? "/", "http://x").pathname;
  const answer = ROUTES[route];
  if (answer === undefined) {
    response.writeHead(200, { "content-type": "text/plain" });
    response.end(`${request.method} ${route} ${body}`);
    return;
  }
  const [status, location] = answer;
  response.writeHead(status, location === undefined ? {} : { location: location() });
  response.end();
}

// each path's status and, for a redirect, where it points
const ROUTES: Record<string, [number, (() => string)?]> = {
  "/moved": [301, () => `http://localhost:${port}/target`],
  "/same": [301, () => "/target"],
  "/kept": [308, () => "/target"],
  "/away": [302, () => "https://undeclared.example/target"],
  "/loop": [302, () => "/loop"],
  "/down": [522],
  "/blocked": [403],
};

beforeAll(async () => {
  server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => respond(request, response, body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  ({ port } = server.address() as AddressInfo);
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

const site = () => `http://127.0.0.1:${port}`;
const HOSTS = ["127.0.0.1", "localhost"];

function manifest(overrides: Partial<SourceManifest>): SourceManifest {
  return {
    slug: "com.example.mirrored",
    name: "Mirrored",
    description: "",
    version: "1.0.0",
    minAppVersion: "1.0.0",
    contractVersion: "1.0",
    languages: ["en"],
    baseURL: "https://example.net",
    hosts: ["example.net"],
    contentRating: "mixed",
    sort: { default: "new", options: [{ id: "new", name: "New" }] },
    ...overrides,
  } as SourceManifest;
}

describe("declaredHosts", () => {
  it("adds every literal mirror's host to hosts, once", () => {
    // arrange
    const mirrored = manifest({
      mirrors: ["https://example.com", "https://example.net/", "${backup}"],
    });

    // act
    const hosts = declaredHosts(mirrored);

    // assert
    expect(hosts).toEqual(["example.net", "example.com"]);
    expect(declares("cdn.example.com", hosts)).toBe(true);
    expect(declares("example.org", hosts)).toBe(false);
  });
});

describe("candidates and withBase", () => {
  it("lists baseURL then the mirrors and fills ${baseURL} without a doubled slash", () => {
    // arrange
    const mirrored = manifest({ mirrors: ["https://example.com/"] });

    // act
    const all = candidates(mirrored);
    const ping = withBase("${baseURL}/robots.txt", "https://example.com/");

    // assert
    expect(all).toEqual(["https://example.net", "https://example.com/"]);
    expect(ping).toBe("https://example.com/robots.txt");
  });
});

describe("scriptHeaders", () => {
  it("lays api over all, fills settings and the base, and drops what stays unfilled", () => {
    // arrange
    const manifest = {
      baseURL: "https://example.com",
      hosts: [],
      headers: {
        all: { "X-Referer": "${baseURL}/", "X-Kind": "all", "X-Gone": "${missing}" },
        api: { "x-kind": "api", "X-Key": "${apiKey}", "X-Empty": "${empty}" },
        pages: { "X-Page": "never" },
      },
    } as unknown as SourceManifest;

    // act
    const headers = scriptHeaders(manifest, "https://mirror.example/", { apiKey: "k", empty: "" });

    // assert
    expect(headers).toEqual({
      "X-Referer": "https://mirror.example/",
      "x-kind": "api",
      "X-Key": "k",
    });
  });

  it("is empty for a manifest without headers", () => {
    // arrange
    const manifest = { baseURL: "https://example.com", hosts: [] } as unknown as SourceManifest;

    // act
    const headers = scriptHeaders(manifest, "https://example.com", {});

    // assert
    expect(headers).toEqual({});
  });
});

describe("follow", () => {
  it("follows a GET to another declared host", async () => {
    // act
    const response = await follow({ url: `${site()}/moved`, method: "GET", headers: {} }, HOSTS);

    // assert
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("GET /target ");
  });

  it("fails a POST redirected to another host as moved instead of resending it as a GET", async () => {
    // arrange
    const request = { url: `${site()}/moved`, method: "POST", headers: {}, body: "{}" };
    seen.length = 0;

    // act
    const failure = await follow(request, HOSTS).catch((error: unknown) => error);

    // assert
    expect(failure).toBeInstanceOf(HostRefusal);
    expect((failure as HostRefusal).code).toBe("moved");
    expect((failure as HostRefusal).message).toContain(`http://localhost:${port}`);
    expect(seen.map((entry) => entry.url)).toEqual(["/moved"]);
  });

  it("drops the credential headers on a hop to another host and keeps them on the same host", async () => {
    // arrange
    const headers = { cookie: "session=1", authorization: "Bearer t", "x-kept": "1" };
    seen.length = 0;

    // act
    await follow({ url: `${site()}/moved`, method: "GET", headers }, HOSTS);
    await follow({ url: `${site()}/same`, method: "GET", headers }, HOSTS);

    // assert
    const [, crossed, , same] = seen;
    expect(crossed?.headers).not.toHaveProperty("cookie");
    expect(crossed?.headers).not.toHaveProperty("authorization");
    expect(crossed?.headers["x-kept"]).toBe("1");
    expect(same?.headers).toMatchObject({ cookie: "session=1", authorization: "Bearer t" });
  });

  it("drops the content type with the body when a POST is resent as a GET", async () => {
    // arrange
    const request = {
      url: `${site()}/same`,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    };
    seen.length = 0;

    // act
    await follow(request, HOSTS);

    // assert
    expect(seen[1]?.method).toBe("GET");
    expect(seen[1]?.headers).not.toHaveProperty("content-type");
  });

  it("follows a POST on the same host the way the Fetch spec does", async () => {
    // arrange
    const demoted = { url: `${site()}/same`, method: "POST", headers: {}, body: "{}" };
    const kept = { url: `${site()}/kept`, method: "POST", headers: {}, body: "{}" };

    // act
    const texts = await Promise.all(
      [demoted, kept].map(async (r) => (await follow(r, HOSTS)).text()),
    );

    // assert
    expect(texts).toEqual(["GET /target ", "POST /target {}"]);
  });

  it("refuses a redirect to an undeclared host before sending anything there", async () => {
    // act
    const failure = await follow(
      { url: `${site()}/away`, method: "GET", headers: {} },
      HOSTS,
    ).catch((error: unknown) => error);

    // assert
    expect((failure as HostRefusal).code).toBe("forbiddenHost");
    expect((failure as HostRefusal).message).toBe("redirected to undeclared.example");
  });

  it("gives up on a redirect loop", async () => {
    // act
    const failure = await follow(
      { url: `${site()}/loop`, method: "GET", headers: {} },
      HOSTS,
    ).catch((error: unknown) => error);

    // assert
    expect((failure as HostRefusal).code).toBe("forbiddenHost");
  });
});

describe("probe", () => {
  it("tells a moved origin, a dead one, a blocked one and an unreachable one apart", async () => {
    // arrange
    const at = (path: string) => manifest({ pingURL: `\${baseURL}${path}` });

    // act
    const results = await Promise.all([
      probe(at("/moved"), site()),
      probe(at("/down"), site()),
      probe(at("/blocked"), site()),
      probe(at("/ok"), site()),
      probe(manifest({}), "http://127.0.0.1:1"),
    ]);

    // assert
    expect(results.slice(0, 4)).toEqual([
      { kind: "moved", to: `http://localhost:${port}` },
      { kind: "dead", reason: "522" },
      { kind: "healthy", status: 403 },
      { kind: "healthy", status: 200 },
    ]);
    expect(results[4]?.kind).toBe("dead");
  });
});

describe("choose", () => {
  const mirrored = manifest({ mirrors: ["https://a.example", "https://b.example"] });
  const fake =
    (health: Record<string, Health>) =>
    async (base: string): Promise<Health> =>
      health[base] ?? { kind: "healthy", status: 200 };

  it("fails over past a moved primary and a dead mirror to the first that answers", async () => {
    // act
    const choice = await choose(
      mirrored,
      undefined,
      fake({
        "https://example.net": { kind: "moved", to: "https://elsewhere.example" },
        "https://a.example": { kind: "dead", reason: "522" },
      }),
    );

    // assert
    expect(choice).toEqual({
      active: "https://b.example",
      notes: [
        "https://example.net moved to https://elsewhere.example",
        "https://a.example is down (522)",
      ],
    });
  });

  it("keeps a pinned mirror even when it is down, and says so", async () => {
    // act
    const choice = await choose(
      mirrored,
      "https://a.example",
      fake({ "https://a.example": { kind: "dead", reason: "fetch failed" } }),
    );

    // assert
    expect(choice).toEqual({
      active: "https://a.example",
      notes: ["pinned https://a.example is down (fetch failed)"],
    });
  });

  it("stays on the primary when nothing answers", async () => {
    // act
    const choice = await choose(mirrored, undefined, async () => ({ kind: "dead", reason: "x" }));

    // assert
    expect(choice.active).toBe("https://example.net");
    expect(choice.notes.at(-1)).toBe("no mirror answered");
  });
});
