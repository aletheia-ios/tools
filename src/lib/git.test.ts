import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { gitEnv, gitSync, REPOSITORY_VARIABLES } from "./git";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("gitEnv", () => {
  it("drops the variables that point git at another repository", () => {
    // arrange
    for (const name of REPOSITORY_VARIABLES) vi.stubEnv(name, "/elsewhere");

    // act
    const env = gitEnv();

    // assert
    for (const name of REPOSITORY_VARIABLES) expect(env).not.toHaveProperty(name);
  });

  it("lists every variable git treats as repository-local", () => {
    // arrange
    const cwd = process.cwd();

    // act
    const listed = gitSync(["rev-parse", "--local-env-vars"], cwd).stdout.trim().split("\n");

    // assert
    expect(new Set(listed)).toEqual(new Set(REPOSITORY_VARIABLES));
  });

  it("keeps everything else and leaves process.env alone", () => {
    // arrange
    vi.stubEnv("GIT_DIR", "/elsewhere");
    vi.stubEnv("GIT_AUTHOR_DATE", "2024-05-06T07:08:09Z");
    vi.stubEnv("GIT_CEILING_DIRECTORIES", "/ceiling");
    vi.stubEnv("GIT_NAMESPACE", "namespace");
    vi.stubEnv("GIT_DISCOVERY_ACROSS_FILESYSTEM", "1");

    // act
    const env = gitEnv();

    // assert
    expect(env.GIT_AUTHOR_DATE).toBe("2024-05-06T07:08:09Z");
    expect(env.GIT_CEILING_DIRECTORIES).toBe("/ceiling");
    expect(env.GIT_NAMESPACE).toBe("namespace");
    expect(env.GIT_DISCOVERY_ACROSS_FILESYSTEM).toBe("1");
    expect(env.PATH).toBe(process.env.PATH);
    expect(process.env.GIT_DIR).toBe("/elsewhere");
  });
});

describe("git runner", () => {
  it("no source file outside lib/git.ts spawns git itself", async () => {
    // arrange
    const src = join(import.meta.dirname, "..");
    const files = (await readdir(src, { recursive: true })).filter(
      (file) =>
        file.endsWith(".ts") && !file.endsWith(".test.ts") && file !== join("lib", "git.ts"),
    );

    // act
    const spawning: string[] = [];
    for (const file of files) {
      if ((await readFile(join(src, file), "utf8")).includes('"git"')) spawning.push(file);
    }

    // assert
    expect(spawning).toEqual([]);
  });
});
