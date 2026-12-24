import { readFileSync } from "node:fs";
import { extname } from "node:path";
import { HOST_FEATURES, type HostFeature } from "@aletheia-ios/sdk/host";
import { transformSync } from "esbuild";

/** Each sdk wrapper that needs a host v2 feature, by its exported name. */
const WRAPPERS: Record<string, HostFeature> = {
  fetchBytes: "bytes",
  store: "store",
  now: "now",
  evaluatePage: "web",
};

/** Named imports from the host module: the braces' contents. */
const NAMED = /import\s*(?:type\s+)?\{([^}]*)\}\s*from\s*["']@aletheia-ios\/sdk\/host["']/g;

/** A namespace import of the host module: its local name. */
const NAMESPACE = /import\s*\*\s*as\s+([\w$]+)\s+from\s*["']@aletheia-ios\/sdk\/host["']/g;

/** A `type` marker on one named import, and the `as` that renames one. */
const TYPE_PREFIX = /^type\s+/;
const ALIAS = /\s+as\s+/;

/** A request asking for bytes, through `request` or `__host.fetch`. */
const BYTES = /\bresponseType\s*:\s*["']bytes["']/;

/** A v2 member read straight off the bridge. */
const BRIDGE = /\b__host\s*(?:\?\.|\.)\s*(store|now|web)\b/g;

/** The members `BRIDGE` can find, by the feature they are. */
const MEMBERS: Record<string, HostFeature> = { store: "store", now: "now", web: "web" };

/** Where a feature was found: the feature and what in the code used it. */
export interface FeatureUse {
  feature: HostFeature;
  via: string;
}

/** The loader for a source file, or null for one that is not code (json, text). */
function loader(file: string): "ts" | "tsx" | "js" | "jsx" | null {
  const extension = extname(file).slice(1);
  if (extension === "ts" || extension === "mts" || extension === "cts") return "ts";
  if (extension === "tsx" || extension === "jsx") return extension;
  if (extension === "js" || extension === "mjs" || extension === "cjs") return "js";
  return null;
}

/** Uses through named imports of the host module, a renamed one by its exported name. */
function namedUses(code: string): FeatureUse[] {
  const uses: FeatureUse[] = [];
  for (const [, names = ""] of code.matchAll(NAMED)) {
    for (const entry of names.split(",")) {
      const name = entry.trim().replace(TYPE_PREFIX, "").split(ALIAS)[0] ?? "";
      const feature = WRAPPERS[name];
      if (feature !== undefined) uses.push({ feature, via: name });
    }
  }
  return uses;
}

/** Uses through a namespace import of the host module: `ns.fetchBytes` and the like. */
function namespaceUses(code: string): FeatureUse[] {
  const uses: FeatureUse[] = [];
  for (const [, local = ""] of code.matchAll(NAMESPACE)) {
    for (const [name, feature] of Object.entries(WRAPPERS)) {
      if (new RegExp(`\\b${local.replace("$", "\\$")}\\s*\\.\\s*${name}\\b`).test(code)) {
        uses.push({ feature, via: `${local}.${name}` });
      }
    }
  }
  return uses;
}

/** Uses that skip the wrappers: a bytes request, or a v2 member read off the bridge. */
function directUses(code: string): FeatureUse[] {
  const uses: FeatureUse[] = [];
  if (BYTES.test(code)) uses.push({ feature: "bytes", via: 'responseType: "bytes"' });
  for (const [, member = ""] of code.matchAll(BRIDGE)) {
    const feature = MEMBERS[member];
    if (feature !== undefined) uses.push({ feature, via: `__host.${member}` });
  }
  return uses;
}

/** The host v2 features one file's code uses, comments and types stripped first. */
function usesIn(code: string): FeatureUse[] {
  return [...namedUses(code), ...namespaceUses(code), ...directUses(code)];
}

/**
 * The host v2 features the package's own code uses, over every file the bundle took in
 * outside `node_modules` (shared code in the repository included).
 *
 * Read from imports of the sdk's wrappers (`fetchBytes`, `store`, `now`, `evaluatePage`), a
 * `responseType: "bytes"` request and the bridge's v2 members used directly. Each file is
 * compiled with esbuild first, so a comment or a type never counts.
 */
export function hostFeatures(files: string[]): FeatureUse[] {
  const uses: FeatureUse[] = [];
  for (const file of files) {
    const kind = loader(file);
    if (kind === null || file.includes("/node_modules/")) continue;
    const { code } = transformSync(readFileSync(file, "utf8"), { loader: kind, format: "esm" });
    uses.push(...usesIn(code));
  }
  return uses;
}

/** Whether version `a` is above `b`, comparing dotted numbers part by part. */
export function above(a: string, b: string): boolean {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return false;
}

/**
 * One line per host v2 feature the package uses that its `minAppVersion` predates.
 *
 * Each names the feature, what used it and the version it needs, once per feature.
 */
export function featureProblems(
  folder: string,
  minAppVersion: string,
  uses: FeatureUse[],
): string[] {
  const seen = new Set<HostFeature>();
  const problems: string[] = [];
  for (const { feature, via } of uses) {
    const needs = HOST_FEATURES[feature];
    if (seen.has(feature) || !above(needs, minAppVersion)) continue;
    seen.add(feature);
    problems.push(
      `${folder}: uses ${via} (host feature "${feature}"), which needs Aletheia ${needs} or newer, but minAppVersion is ${minAppVersion}`,
    );
  }
  return problems;
}
