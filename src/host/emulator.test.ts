import { describe, expect, it } from "vitest";
import { createHost, install, type Outgoing, type Transport, type Wire } from "./emulator";

/** A transport that records what it was sent and answers every request with `wire`. */
function recording(wire: Partial<Wire> = {}): Transport & { sent: Outgoing[] } {
  const sent: Outgoing[] = [];
  return {
    sent,
    fetch: (request) => {
      sent.push(request);
      return Promise.resolve({ status: 200, headers: {}, url: request.url, text: "", ...wire });
    },
    evaluate: () => Promise.resolve("null"),
  };
}

describe("createHost", () => {
  it("sends a GET with the host's user agent and answers with the transport's response", async () => {
    // arrange
    const transport = recording({ status: 404, headers: { "x-a": "1" }, text: "gone" });
    const host = createHost(transport, { agent: "agent" });

    // act
    const response = await host.fetch({ url: "https://example.com/a" });

    // assert
    expect(transport.sent).toEqual([
      {
        url: "https://example.com/a",
        method: "GET",
        headers: { "user-agent": "agent" },
        responseType: "text",
      },
    ]);
    expect(response).toEqual({
      status: 404,
      headers: { "x-a": "1" },
      url: "https://example.com/a",
      text: "gone",
    });
  });

  it("keeps the headers the host owns out of the script's hands, whatever their case", async () => {
    // arrange
    const transport = recording();
    const host = createHost(transport, { agent: "agent" });

    // act
    await host.fetch({
      url: "https://example.com/a",
      headers: {
        "User-Agent": "spoofed",
        "Accept-Encoding": "identity",
        "content-length": "9",
        "X-Requested-With": "fetch",
      },
    });

    // assert
    expect(transport.sent[0]?.headers).toEqual({
      "user-agent": "agent",
      "X-Requested-With": "fetch",
    });
  });

  it("lets the manifest set the user agent, and a script override the manifest's other headers", async () => {
    // arrange
    const transport = recording();
    const headers = { "User-Agent": "manifest", "X-Site-Key": "manifest" };
    const host = createHost(transport, { agent: "agent", headers });

    // act
    await host.fetch({ url: "https://example.com/a", headers: { "x-site-key": "script" } });

    // assert
    expect(transport.sent[0]?.headers).toEqual({
      "User-Agent": "manifest",
      "x-site-key": "script",
    });
  });

  it("passes a POST body through", async () => {
    // arrange
    const transport = recording();
    const host = createHost(transport, { agent: "agent" });

    // act
    await host.fetch({ url: "https://example.com/a", method: "POST", body: "q=1" });

    // assert
    expect(transport.sent[0]).toMatchObject({ method: "POST", body: "q=1" });
  });

  it("rejects with the transport's code on an error of its own", async () => {
    // arrange
    const failing: Transport = {
      ...recording(),
      fetch: () => Promise.reject(Object.assign(new Error("evil.example"), { code: "moved" })),
    };
    const host = createHost(failing, { agent: "agent" });

    // act
    const attempt = host.fetch({ url: "https://example.com/a" });

    // assert
    await expect(attempt).rejects.toMatchObject({ code: "moved", message: "evil.example" });
  });

  it("rejects without a code when the transport threw something plain", async () => {
    // arrange
    const failing: Transport = { ...recording(), fetch: () => Promise.reject("offline") };
    const host = createHost(failing, { agent: "agent" });

    // act
    const attempt = host.fetch({ url: "https://example.com/a" });

    // assert
    await expect(attempt).rejects.toThrow("offline");
    await expect(attempt).rejects.not.toHaveProperty("code");
  });
});

describe("install", () => {
  it("removes what the app lacks and puts __host beside the html bridge", () => {
    // arrange
    const html = { parse: () => 0 };
    const global: Record<string, unknown> = {
      atob: () => "",
      print: () => undefined,
      __html: html,
    };

    // act
    install(global, recording(), { agent: "a" });

    // assert
    expect(global).not.toHaveProperty("atob");
    expect(global).not.toHaveProperty("print");
    expect(global.__host).toMatchObject({ html, fetch: expect.any(Function) });
  });
});
