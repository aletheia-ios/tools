import { fromBase64, fromUTF8, toUTF8 } from "./bytes";
import { hostError, rehome } from "./errors";
import { requestHeaders } from "./headers";
import { declares, hostOf } from "./hosts";
import { createStore, type Store } from "./store";
import { type PageOptions, type PageTarget, pageOptions, pageTarget, singleFlight } from "./web";

/**
 * The stand-in for the app's script host, written once for both runtimes.
 *
 * `check` runs it inside JavaScriptCore against fixtures and `live` runs it inside a Node vm
 * against the network. Everything the app's host decides on its own side of the bridge lives
 * here: header policy, the allowlist, the argument checks and their error codes, bytes, the
 * store, the clock and single-flight page loads. A transport only moves data. This module is
 * bundled for the engines, so it must not pull the sdk or any Node module in behind it.
 */

/** How a source asks for the body. */
export type ResponseType = "text" | "bytes";

/** A request as the emulator hands it to a transport, the host's header policy applied. */
export interface Outgoing {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
  responseType: ResponseType;
}

/**
 * What a transport answers with: the body as `text`, or as base64 in `bodyBase64`.
 *
 * Base64 rather than a typed array, so bytes cross from Node into the vm as a string and the
 * emulator builds the `Uint8Array` in the script's own realm, as the app does.
 */
export interface Wire {
  status: number;
  headers: Record<string, string>;
  url: string;
  text?: string;
  bodyBase64?: string;
}

/** Where the emulator's work goes: fixtures for `check`, the network and a browser for `live`. */
export interface Transport {
  fetch: (request: Outgoing) => PromiseLike<Wire>;
  /** Loads the page and resolves with the result as JSON text. */
  evaluate: (target: PageTarget, options: PageOptions) => PromiseLike<string | undefined>;
}

/** What the host knows about the source besides its script. */
export interface HostOptions {
  /** The user agent a request carries when the manifest's headers set none. */
  agent: string;
  /** The manifest's `all` and `api` headers, placeholders already filled. */
  headers?: Record<string, string>;
  /** The declared hosts, mirrors included; absent, every host is allowed, as fixtures need. */
  hosts?: string[];
  /** The base URL the source runs against, whose host's clock skew `now()` applies. */
  baseURL?: string;
  /** The device clock in ms; `Date.now` unless a test pins it. */
  clock?: () => number;
}

/** A request as a source hands it to `__host.fetch`. */
export interface ScriptRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  responseType?: ResponseType;
}

/** What `__host.fetch` resolves with; `bytes` only when the request asked for them. */
export interface ScriptResponse {
  status: number;
  headers: Record<string, string>;
  url: string;
  text: string;
  bytes?: Uint8Array;
}

/** The members of `__host` the emulator provides; `html` is the bridge's own. */
export interface EmulatedHost {
  fetch: (request: ScriptRequest) => Promise<ScriptResponse>;
  store: Store;
  now: () => number;
  web: { evaluate: (target: PageTarget, options: PageOptions) => Promise<unknown> };
}

/** The response types a request may ask for. */
const RESPONSE_TYPES = new Set<unknown>([undefined, "text", "bytes"]);

/**
 * Checks a script's request and builds what goes out, the way the app's bridge does.
 *
 * @throws `parse` for a request that is not one, a URL without a host or an unknown
 *   `responseType`; `forbiddenHost` with the host for one the manifest does not declare.
 */
function outgoing(request: unknown, options: HostOptions): Outgoing {
  if (typeof request !== "object" || request === null) throw hostError("parse", "bad request");
  const fields = request as ScriptRequest;
  const host = typeof fields.url === "string" ? hostOf(fields.url) : null;
  if (host === null) throw hostError("parse", "bad url");
  if (!RESPONSE_TYPES.has(fields.responseType)) throw hostError("parse", "bad responseType");
  if (options.hosts !== undefined && !declares(host, options.hosts)) {
    throw hostError("forbiddenHost", host);
  }
  return {
    url: fields.url,
    method: fields.method ?? "GET",
    headers: requestHeaders(options.headers ?? {}, fields.headers ?? {}, options.agent),
    ...(fields.body === undefined ? {} : { body: fields.body }),
    responseType: fields.responseType ?? "text",
  };
}

/** `headers` with every name lower-cased, as the app reports them. */
function lowered(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]),
  );
}

/**
 * The response a script sees: header names lower-cased, and `text`, or `bytes` with `text`
 * empty when it asked for them.
 */
function response(wire: Wire, type: ResponseType): ScriptResponse {
  const base = { status: wire.status, headers: wire.headers, url: wire.url };
  if (type === "bytes") {
    const bytes =
      wire.bodyBase64 === undefined ? toUTF8(wire.text ?? "") : fromBase64(wire.bodyBase64);
    return { ...base, text: "", bytes };
  }
  return { ...base, text: wire.text ?? fromUTF8(fromBase64(wire.bodyBase64 ?? "")) };
}

/**
 * The clock skew of every host a response has come from, the most recent `Date` winning, and
 * `now()` over it: the device clock plus the base URL host's skew, as whole ms. The skew is 0
 * until a response from that host carries a `Date`. `record` takes lower-cased headers.
 */
function serverClock(options: HostOptions): {
  record: (wire: Wire) => void;
  now: () => number;
} {
  const clock = options.clock ?? Date.now;
  const offsets = new Map<string, number>();
  const base = options.baseURL === undefined ? null : hostOf(options.baseURL);
  return {
    record(wire) {
      const host = hostOf(wire.url);
      const date = Date.parse(wire.headers.date ?? "");
      if (host !== null && Number.isFinite(date)) offsets.set(host, date - clock());
    },
    now: () => Math.round(clock() + (base === null ? 0 : (offsets.get(base) ?? 0))),
  };
}

/** Settles an in-realm promise from a transport's, its failure re-created in this realm. */
function settle<T>(work: () => PromiseLike<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    work().then(resolve, (error: unknown) => reject(rehome(error)));
  });
}

/** Makes the emulated `__host` members over `transport`. */
export function createHost(transport: Transport, options: HostOptions): EmulatedHost {
  const clock = serverClock(options);
  const flight = singleFlight<unknown>();

  const evaluate = (target: unknown, given: unknown): Promise<unknown> => {
    let checked: { target: PageTarget; host: string };
    let page: PageOptions;
    try {
      checked = pageTarget(target);
      page = pageOptions(given);
      if (options.hosts !== undefined && !declares(checked.host, options.hosts)) {
        throw hostError("forbiddenHost", checked.host);
      }
    } catch (error) {
      return Promise.reject(error);
    }
    const key = JSON.stringify([checked.target, page.inject, page.until ?? null]);
    return flight(key, () =>
      settle(() => transport.evaluate(checked.target, page)).then((json) =>
        json === undefined ? null : (JSON.parse(json) as unknown),
      ),
    );
  };

  return {
    fetch(request) {
      let sent: Outgoing;
      try {
        sent = outgoing(request, options);
      } catch (error) {
        return Promise.reject(error);
      }
      return settle(() => transport.fetch(sent)).then((answer) => {
        const wire = { ...answer, headers: lowered(answer.headers) };
        clock.record(wire);
        return response(wire, sent.responseType);
      });
    },
    store: createStore(options.clock ?? Date.now),
    now: clock.now,
    web: { evaluate },
  };
}

/**
 * Globals a runtime may carry that the app's JSContext does not, removed before `__host` goes in.
 *
 * Verified in the app on iOS 27.2: a bare JSContext has no `atob`, `btoa`, `TextEncoder`,
 * `TextDecoder`, `URL` or `fetch` (it does have `Uint8Array.fromBase64`, which stays). A Node vm
 * context lacks those already; the macOS jsc shell adds `atob`, `btoa`, `setTimeout`,
 * `performance` and its own helpers, which a source could lean on and then fail on a device.
 */
const ABSENT = [
  "atob",
  "btoa",
  "TextEncoder",
  "TextDecoder",
  "URL",
  "URLSearchParams",
  "fetch",
  "setTimeout",
  "setInterval",
  "clearTimeout",
  "clearInterval",
  "queueMicrotask",
  "structuredClone",
  "performance",
  "print",
  "printErr",
  "debug",
  "describe",
  "describeArray",
  "drainMicrotasks",
  "gc",
  "fullGC",
  "edenGC",
  "load",
  "loadString",
  "run",
  "runString",
  "read",
  "readFile",
  "readline",
  "checkSyntax",
  "jscStack",
  "openFile",
  "preciseTime",
  "quit",
  "version",
  "scriptArgs",
  "arguments",
  "$",
  "$262",
  "$vm",
  "$agent",
];

/**
 * Installs `__host` on `global`: the emulated members beside the html bridge already there,
 * after removing every name the app's JSContext lacks.
 */
export function install(global: object, transport: Transport, options: HostOptions): void {
  const scope = global as Record<string, unknown>;
  for (const name of ABSENT) delete scope[name];
  scope.__host = { ...createHost(transport, options), html: scope.__html };
}
