import vm from "node:vm";
import type { Revalidating, Source } from "@aletheia-ios/sdk/types";
import type { HostOptions, Outgoing, Transport, Wire } from "@/host/emulator";
import { pageBrowser } from "@/lib/browser";
import { engine } from "@/lib/engine";
import { follow, LIVE_AGENT } from "@/lib/mirrors";

/** The exported source as `live` calls it: the contract plus revalidation when present. */
export type LiveSource = Source & Partial<Revalidating>;

/** What the live host knows about the source besides its script. */
export interface LiveHost {
  /** Declared hosts, mirrors included. */
  hosts: string[];
  /** The manifest's api headers, from `scriptHeaders`. */
  headers?: Record<string, string>;
  /** The base URL the run uses, whose host's clock `now()` follows. */
  baseURL?: string;
}

/** A source running under the live host, and how to shut the host's browser down. */
export interface Live {
  source: LiveSource;
  close: () => Promise<void>;
}

/** The body of a network response the way the emulator takes it for `type`. */
async function wire(response: Response, type: Outgoing["responseType"]): Promise<Wire> {
  const head = {
    status: response.status,
    headers: Object.fromEntries(response.headers),
    url: response.url,
  };
  return type === "bytes"
    ? { ...head, bodyBase64: Buffer.from(await response.arrayBuffer()).toString("base64") }
    : { ...head, text: await response.text() };
}

/**
 * Evaluates the bundle in a node vm with a real network and a real browser behind `__host`.
 *
 * The shared emulator decides everything the app's host does on its side (headers, the
 * allowlist, argument checks, bytes, store, clock); this only moves data. Every redirect hop
 * is held to the manifest's `hosts` the way the app holds it, so a source that reaches
 * somewhere it did not declare fails here too. `web.evaluate` runs in headless Chromium,
 * started on first use. The html bridge is the same bundle `check` runs, so a selector cannot
 * behave differently between the two.
 */
export function liveSource(bundle: string, host: LiveHost): Live {
  // the html bridge's entity tables decode with atob as it loads; __emulate removes it again
  // before the bundle runs, as the app's JSContext has none
  const context = vm.createContext({ console, atob });
  vm.runInContext(engine(), context);
  const browser = pageBrowser(host.hosts, LIVE_AGENT);
  const transport: Transport = {
    fetch: async (request) => wire(await follow(request, host.hosts), request.responseType),
    evaluate: (target, page) => browser.evaluate(target, page),
  };
  const options: HostOptions = {
    agent: LIVE_AGENT,
    hosts: host.hosts,
    ...(host.headers === undefined ? {} : { headers: host.headers }),
    ...(host.baseURL === undefined ? {} : { baseURL: host.baseURL }),
  };
  context.__emulate(transport, options);
  vm.runInContext(bundle, context);
  return { source: context.__source as LiveSource, close: browser.close };
}
