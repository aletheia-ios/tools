import { describe, expect, it } from "vitest";
import { createHost, type Outgoing, type Transport, type Wire } from "./emulator";

/** A transport that records what it was sent and answers every request with `wire`. */
function recording(wire: Partial<Wire> = {}): Transport & { sent: Outgoing[] } {
  const sent: Outgoing[] = [];
  return {
    sent,
    fetch: (request) => {
      sent.push(request);
      return Promise.resolve({ status: 200, headers: {}, url: request.url, text: "", ...wire });
    },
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
      { url: "https://example.com/a", method: "GET", headers: { "user-agent": "agent" } },
    ]);
    expect(response).toEqual({
      status: 404,
      headers: { "x-a": "1" },
      url: "https://example.com/a",
      text: "gone",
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
    const failing: Transport = { fetch: () => Promise.reject("offline") };
    const host = createHost(failing, { agent: "agent" });

    // act
    const attempt = host.fetch({ url: "https://example.com/a" });

    // assert
    await expect(attempt).rejects.toThrow("offline");
    await expect(attempt).rejects.not.toHaveProperty("code");
  });
});

describe("engine entry", () => {
  it("installs __host with the html bridge beside the emulated members", async () => {
    // arrange
    const scope = globalThis as Record<string, unknown>;
    scope.__html = { parse: () => 0 };
    await import("./engine");

    // act
    (scope.__emulate as (t: Transport, o: { agent: string }) => void)(recording(), {
      agent: "a",
    });

    // assert
    expect(scope.__host).toMatchObject({ html: scope.__html, fetch: expect.any(Function) });
    delete scope.__html;
    delete scope.__host;
    delete scope.__emulate;
  });
});
