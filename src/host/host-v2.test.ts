import { describe, expect, it } from "vitest";
import { createHost, type HostOptions, type Transport, type Wire } from "./emulator";
import type { PageOptions, PageTarget } from "./web";

/** A transport answering every fetch with `wire` and every page with `page`. */
function answering(
  wire: Partial<Wire> = {},
  page: (target: PageTarget, options: PageOptions) => Promise<string | undefined> = () =>
    Promise.resolve('{"ok":true}'),
): Transport & { pages: [PageTarget, PageOptions][] } {
  const pages: [PageTarget, PageOptions][] = [];
  return {
    pages,
    fetch: (request) => Promise.resolve({ status: 200, headers: {}, url: request.url, ...wire }),
    evaluate: (target, options) => {
      pages.push([target, options]);
      return page(target, options);
    },
  };
}

const OPTIONS: HostOptions = { agent: "agent" };

describe("bytes", () => {
  it("hands back bytes from a base64 body and an empty text", async () => {
    // arrange
    const host = createHost(answering({ bodyBase64: "AP8B" }), OPTIONS);

    // act
    const response = await host.fetch({ url: "https://example.com/", responseType: "bytes" });

    // assert
    expect(response.text).toBe("");
    expect(response.bytes).toBeInstanceOf(Uint8Array);
    expect([...(response.bytes ?? [])]).toEqual([0, 255, 1]);
  });

  it("hands back a text body as its UTF-8 bytes", async () => {
    // arrange
    const host = createHost(answering({ text: "é" }), OPTIONS);

    // act
    const response = await host.fetch({ url: "https://example.com/", responseType: "bytes" });

    // assert
    expect([...(response.bytes ?? [])]).toEqual([0xc3, 0xa9]);
  });

  it("decodes a base64 body as UTF-8 for a text request, with no bytes field", async () => {
    // arrange
    const host = createHost(answering({ bodyBase64: "w6k=" }), OPTIONS);

    // act
    const response = await host.fetch({ url: "https://example.com/" });

    // assert
    expect(response.text).toBe("é");
    expect(response).not.toHaveProperty("bytes");
  });

  it("lower-cases the response's header names", async () => {
    // arrange
    const host = createHost(answering({ text: "", headers: { "X-Enc": "1" } }), OPTIONS);

    // act
    const response = await host.fetch({ url: "https://example.com/" });

    // assert
    expect(response.headers).toEqual({ "x-enc": "1" });
  });
});

describe("request checks", () => {
  it.each([
    ["a request that is not an object", null, "bad request"],
    ["a URL without a host", { url: "/relative" }, "bad url"],
    [
      "an unknown response type",
      { url: "https://example.com/", responseType: "blob" },
      "bad responseType",
    ],
  ])("rejects %s as parse", async (_, request, message) => {
    // arrange
    const host = createHost(answering(), OPTIONS);

    // act
    const attempt = host.fetch(request as never);

    // assert
    await expect(attempt).rejects.toMatchObject({ code: "parse", message });
  });

  it("rejects an undeclared host as forbiddenHost with the host as the message", async () => {
    // arrange
    const host = createHost(answering(), { ...OPTIONS, hosts: ["example.com"] });

    // act
    const allowed = host.fetch({ url: "https://cdn.example.com/a" });
    const refused = host.fetch({ url: "https://Evil.example/a" });

    // assert
    await expect(allowed).resolves.toMatchObject({ status: 200 });
    await expect(refused).rejects.toMatchObject({ code: "forbiddenHost", message: "evil.example" });
  });
});

describe("now", () => {
  it("is the device clock until the base host's Date tells a skew, in whole ms", async () => {
    // arrange
    let device = 1_000_000.4;
    const date = new Date(1_060_000).toUTCString();
    const host = createHost(answering({ text: "", headers: { date } }), {
      ...OPTIONS,
      baseURL: "https://example.com/",
      clock: () => device,
    });
    const before = host.now();

    // act
    await host.fetch({ url: "https://other.example/" });
    const otherHost = host.now();
    await host.fetch({ url: "https://example.com/" });
    device += 500;
    const after = host.now();

    // assert
    expect(before).toBe(1_000_000);
    expect(otherHost).toBe(1_000_000);
    expect(after).toBe(1_060_500);
  });

  it("is the device clock without a base URL", () => {
    // arrange
    const host = createHost(answering(), { ...OPTIONS, clock: () => 42 });

    // act
    const now = host.now();

    // assert
    expect(now).toBe(42);
  });
});

describe("web.evaluate", () => {
  it("passes a checked target and options through, the timeout defaulted, and parses the JSON", async () => {
    // arrange
    const transport = answering();
    const host = createHost(transport, OPTIONS);

    // act
    const value = await host.web.evaluate({ url: "https://example.com/" }, {
      inject: "return 1",
    } as PageOptions);
    await host.web.evaluate(
      { html: "<p>", baseURL: "https://example.com/" },
      { inject: "", until: "window.x", timeout: 30000 },
    );

    // assert
    expect(value).toEqual({ ok: true });
    expect(transport.pages).toEqual([
      [{ url: "https://example.com/" }, { inject: "return 1", timeout: 20000 }],
      [
        { html: "<p>", baseURL: "https://example.com/" },
        { inject: "", until: "window.x", timeout: 30000 },
      ],
    ]);
  });

  it("resolves null when the page answered nothing", async () => {
    // arrange
    const host = createHost(
      answering({}, () => Promise.resolve(undefined)),
      OPTIONS,
    );

    // act
    const value = await host.web.evaluate({ url: "https://example.com/" }, {
      inject: "",
    } as PageOptions);

    // assert
    expect(value).toBeNull();
  });

  it.each([
    ["a target that is not an object", "x", { inject: "" }, "target is not an object"],
    [
      "both url and html",
      { url: "https://a.example/", html: "" },
      { inject: "" },
      "target needs exactly one",
    ],
    ["neither url nor html", {}, { inject: "" }, "target needs exactly one"],
    ["a url that is not a string", { url: 5 }, { inject: "" }, "url is not a string"],
    ["a url without a host", { url: "/x" }, { inject: "" }, "url is not a URL"],
    ["html without a baseURL", { html: "" }, { inject: "" }, "baseURL is not a URL"],
    [
      "options that are not an object",
      { url: "https://a.example/" },
      null,
      "options is not an object",
    ],
    ["a missing inject", { url: "https://a.example/" }, {}, "inject is missing"],
    [
      "an until that is not a string",
      { url: "https://a.example/" },
      { inject: "", until: 1 },
      "until is not a string",
    ],
    [
      "a timeout above 30000",
      { url: "https://a.example/" },
      { inject: "", timeout: 30001 },
      "timeout must be",
    ],
    [
      "a timeout of 0",
      { url: "https://a.example/" },
      { inject: "", timeout: 0 },
      "timeout must be",
    ],
    [
      "a timeout that is not a number",
      { url: "https://a.example/" },
      { inject: "", timeout: "1" },
      "timeout must be",
    ],
  ])("rejects %s as parse", async (_, target, options, message) => {
    // arrange
    const host = createHost(answering(), OPTIONS);

    // act
    const attempt = host.web.evaluate(target as never, options as never);

    // assert
    await expect(attempt).rejects.toMatchObject({
      code: "parse",
      message: expect.stringContaining(message),
    });
  });

  it("refuses an undeclared main-frame host, an html target's baseURL included", async () => {
    // arrange
    const host = createHost(answering(), { ...OPTIONS, hosts: ["example.com"] });

    // act
    const attempt = host.web.evaluate({ html: "", baseURL: "https://evil.example/" }, {
      inject: "",
    } as PageOptions);

    // assert
    await expect(attempt).rejects.toMatchObject({ code: "forbiddenHost", message: "evil.example" });
  });

  it("shares one load between identical calls in flight, until included in what is identical", async () => {
    // arrange
    const releases: ((json: string) => void)[] = [];
    const transport = answering({}, () => new Promise<string>((resolve) => releases.push(resolve)));
    const host = createHost(transport, OPTIONS);
    const target = { url: "https://example.com/" };
    const inject = { inject: "a" } as PageOptions;

    // act
    const first = host.web.evaluate(target, inject);
    const second = host.web.evaluate(target, inject);
    const other = host.web.evaluate(target, { inject: "a", until: "x" } as PageOptions);
    const inFlight = transport.pages.length;
    releases[0]?.("1");
    releases[1]?.("3");
    const answers = await Promise.all([first, second, other]);
    const later = host.web.evaluate(target, inject);
    releases[2]?.("2");

    // assert
    expect(inFlight).toBe(2);
    expect(answers).toEqual([1, 1, 3]);
    await expect(later).resolves.toBe(2);
    expect(transport.pages).toHaveLength(3);
  });

  it("rejects with the transport's code, re-created in this realm", async () => {
    // arrange
    const failing = () => Promise.reject(Object.assign(new Error("slow"), { code: "timedOut" }));
    const host = createHost(answering({}, failing), OPTIONS);

    // act
    const attempt = host.web.evaluate({ url: "https://example.com/" }, {
      inject: "",
    } as PageOptions);

    // assert
    await expect(attempt).rejects.toMatchObject({ code: "timedOut", message: "slow" });
  });
});
