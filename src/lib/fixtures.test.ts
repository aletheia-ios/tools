import { describe, expect, it } from "vitest";
import { parseFixtures } from "./fixtures";

describe("parseFixtures", () => {
  it("accepts fetch and page fixtures in one array", () => {
    // arrange
    const json = [
      { match: "/a", status: 403, headers: { "x-enc": "0" }, body: { code: "x" }, times: 1 },
      { match: "/a", bodyBase64: "AAE=" },
      { web: "https://example.com/", value: { any: ["json"] }, times: 2 },
    ];

    // act
    const parsed = parseFixtures(json);

    // assert
    expect(parsed).toEqual({ fixtures: json });
  });

  it("names the entry and the problem for each bad fixture", () => {
    // arrange
    const json = [{ match: "/a", body: "x", bodyBase64: "AA==" }, { match: "/b" }, { web: 1 }];

    // act
    const parsed = parseFixtures(json);

    // assert
    expect(parsed).toHaveProperty("problems");
    const { problems } = parsed as { problems: string[] };
    expect(problems.some((line) => line.startsWith("fixtures/smoke.json 0:"))).toBe(true);
    expect(problems.some((line) => line.startsWith("fixtures/smoke.json 1:"))).toBe(true);
    expect(problems.some((line) => line.startsWith("fixtures/smoke.json 2"))).toBe(true);
  });

  it("names the root when the file is not an array", () => {
    // act
    const parsed = parseFixtures({ responses: [] });

    // assert
    expect(parsed).toEqual({ problems: [expect.stringMatching(/^fixtures\/smoke\.json root:/)] });
  });
});
