import vm from "node:vm";
import type { Revalidating, Source } from "@aletheia-ios/sdk/types";
import type { HostOptions, Outgoing, Transport, Wire } from "@/host/emulator";
import { engine } from "@/lib/engine";
import { declares, follow, LIVE_AGENT } from "@/lib/mirrors";

/** The exported source as `live` calls it: the contract plus revalidation when present. */
export type LiveSource = Source & Partial<Revalidating>;

/**
 * The globals JavaScriptCore has that a bare Node vm context does not.
 *
 * Exactly these two and no more. The engine on the phone provides `atob` and `btoa` but not
 * `TextEncoder`, `fetch` or `URL`, so adding these keeps `live` honest while leaving the rest
 * absent, which is what makes a source that assumes them fail here rather than on a device.
 */
export const ENGINE_GLOBALS = { atob, btoa };

/**
 * Evaluates the bundle in a node vm with a real network behind `__host.fetch`.
 *
 * The manifest's `hosts` allowlist, mirrors included, is enforced on every redirect hop the way
 * the app enforces it, so a source that reaches somewhere it did not declare fails here too,
 * and a POST the site moved fails as moved rather than as whatever the dropped body earns. The
 * html bridge is the same bundle `check` runs, so a selector cannot behave differently between
 * the two.
 */
export function liveSource(bundle: string, hosts: string[]): LiveSource {
  const context = vm.createContext({ console, ...ENGINE_GLOBALS });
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
  const options: HostOptions = { agent: LIVE_AGENT };
  context.__emulate(transport, options);
  vm.runInContext(bundle, context);
  return context.__source as LiveSource;
}
