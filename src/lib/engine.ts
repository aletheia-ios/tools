import { readFileSync } from "node:fs";
import { join } from "node:path";
import { OWN_ROOT } from "@/context";

/**
 * The host as the engine sees it: the html bridge, then the emulator that installs `__host`.
 *
 * Both are compiled to pure JavaScript at build time, so `check` (under JavaScriptCore) and
 * `live` (under a Node vm) evaluate exactly the same code and cannot disagree about what the
 * host does. Evaluating it leaves `__emulate(transport, options)` behind; nothing is
 * installed until that is called.
 */
export function engine(): string {
  const read = (name: string): string => readFileSync(join(OWN_ROOT, "dist", name), "utf8");
  return `${read("html-bridge.js")}\n${read("host-emulator.js")}`;
}
