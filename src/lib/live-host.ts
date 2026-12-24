import vm from "node:vm";
import type { Revalidating, Source } from "@aletheia-ios/sdk/types";
import type { HostOptions, Outgoing, Transport, Wire } from "@/host/emulator";
import { engine } from "@/lib/engine";
import { declares, follow, LIVE_AGENT } from "@/lib/mirrors";

/** The exported source as `live` calls it: the contract plus revalidation when present. */
export type LiveSource = Source & Partial<Revalidating>;

/**
 * Evaluates the bundle in a node vm with a real network behind `__host.fetch`.
 *
 * The manifest's `hosts` allowlist, mirrors included, is enforced on every redirect hop the way
 * the app enforces it, so a source that reaches somewhere it did not declare fails here too,
 * and a POST the site moved fails as moved rather than as whatever the dropped body earns. The
 * html bridge is the same bundle `check` runs, so a selector cannot behave differently between
 * the two. `headers` are the manifest's for script requests, from `scriptHeaders`.
 */
export function liveSource(
  bundle: string,
  hosts: string[],
  headers: Record<string, string> = {},
): LiveSource {
  // the html bridge's entity tables decode with atob as it loads; __emulate removes it again
  // before the bundle runs, as the app's JSContext has none
  const context = vm.createContext({ console, atob });
  vm.runInContext(engine(), context);
  const transport: Transport = {
    async fetch(request: Outgoing): Promise<Wire> {
      const { hostname } = new URL(request.url);
      if (!declares(hostname, hosts)) {
        throw new Error(`host not allowed by source.json: ${hostname}`);
      }
      const response = await follow(request, hosts);
      return {
        status: response.status,
        headers: Object.fromEntries(response.headers),
        url: response.url,
        text: await response.text(),
      };
    },
  };
  const options: HostOptions = { agent: LIVE_AGENT, headers };
  context.__emulate(transport, options);
  vm.runInContext(bundle, context);
  return context.__source as LiveSource;
}
