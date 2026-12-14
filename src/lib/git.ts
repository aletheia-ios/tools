import { execFile, type SpawnSyncReturns, spawnSync } from "node:child_process";
import process from "node:process";
import { promisify } from "node:util";

const REPOSITORY_VARIABLES = ["GIT_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE", "GIT_COMMON_DIR"];

/** Returns process.env without the variables that point git at a repository, so a git hook's repository does not leak into the CLI's git calls. */
export function gitEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !REPOSITORY_VARIABLES.includes(key)),
  );
}

/** Runs git synchronously in `cwd` with `gitEnv()`. */
export function gitSync(args: string[], cwd: string): SpawnSyncReturns<string> {
  return spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv() });
}

/** Runs git in `cwd` with `gitEnv()` and resolves to its standard output, rejecting when git fails. */
export async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await promisify(execFile)("git", args, { cwd, env: gitEnv() });
  return stdout;
}
