import { createHash } from "node:crypto";
import vectors from "@aletheia-ios/sdk/test-vectors/host-v2.json" with { type: "json" };
import { describe, expect, it } from "vitest";
import { createHost } from "./emulator";
import { createStore, STORE_LIMITS } from "./store";

/** A vector's string, or its `{ repeat, count }` shorthand spelled out. */
function spelled(value: unknown): unknown {
  if (typeof value === "object" && value !== null && "repeat" in value && "count" in value) {
    const { repeat, count } = value as { repeat: string; count: number };
    return repeat.repeat(count);
  }
  return value;
}

/** One step of a store case as the vectors write it. */
interface Step {
  at: number;
  op: string;
  key?: unknown;
  value?: unknown;
  ttlSeconds?: number | null;
  expect?: unknown;
  throws?: string;
}

describe("the sdk's shared host v2 vectors", () => {
  it("states the same store limits the emulator enforces", () => {
    // assert
    expect(vectors.store.limits).toEqual(STORE_LIMITS);
  });

  it.each(vectors.store.cases.map((c) => [c.name, c.steps as Step[]] as const))(
    "store: %s",
    (_, steps) => {
      // arrange
      let at = 0;
      const store = createStore(() => at);

      // act and assert, step by step
      for (const step of steps) {
        ({ at } = step);
        const key = spelled(step.key) as string;
        const run = (): unknown => {
          if (step.op === "get") return store.get(key);
          if (step.op === "remove") return store.remove(key);
          return store.set(key, spelled(step.value) as string, step.ttlSeconds);
        };
        if (step.throws === undefined) {
          const result = run();
          if (step.op === "get")
            expect(result, `${step.op} at ${step.at}`).toBe(spelled(step.expect));
        } else {
          expect(run, `${step.op} at ${step.at}`).toThrow(
            expect.objectContaining({ code: step.throws }),
          );
        }
      }
    },
  );

  it.each(vectors.bytes.map((v) => [v.name, v] as const))("bytes: %s", async (_, vector) => {
    // arrange
    const host = createHost(
      {
        fetch: (request) =>
          Promise.resolve({
            status: 200,
            headers: {},
            url: request.url,
            bodyBase64: vector.bodyBase64,
          }),
        evaluate: () => Promise.resolve("null"),
      },
      { agent: "agent" },
    );

    // act
    const response = await host.fetch({ url: "https://example.com/", responseType: "bytes" });

    // assert
    const bytes = response.bytes ?? new Uint8Array();
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(bytes.length).toBe(vector.length);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(vector.sha256);
  });
});
