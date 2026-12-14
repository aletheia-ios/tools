import process from "node:process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { gitEnv } from "./git";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("gitEnv", () => {
  it("drops the variables that point git at another repository", () => {
    // arrange
    vi.stubEnv("GIT_DIR", "/elsewhere");
    vi.stubEnv("GIT_INDEX_FILE", "/elsewhere");
    vi.stubEnv("GIT_WORK_TREE", "/elsewhere");
    vi.stubEnv("GIT_COMMON_DIR", "/elsewhere");

    // act
    const env = gitEnv();

    // assert
    expect(env).not.toHaveProperty("GIT_DIR");
    expect(env).not.toHaveProperty("GIT_INDEX_FILE");
    expect(env).not.toHaveProperty("GIT_WORK_TREE");
    expect(env).not.toHaveProperty("GIT_COMMON_DIR");
  });

  it("keeps everything else and leaves process.env alone", () => {
    // arrange
    vi.stubEnv("GIT_DIR", "/elsewhere");
    vi.stubEnv("GIT_AUTHOR_DATE", "2024-05-06T07:08:09Z");

    // act
    const env = gitEnv();

    // assert
    expect(env.GIT_AUTHOR_DATE).toBe("2024-05-06T07:08:09Z");
    expect(env.PATH).toBe(process.env.PATH);
    expect(process.env.GIT_DIR).toBe("/elsewhere");
  });
});
