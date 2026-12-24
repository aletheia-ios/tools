/**
 * The stand-in for the app's script host, written once for both runtimes.
 *
 * `check` runs it inside JavaScriptCore against fixtures and `live` runs it inside a Node vm
 * against the network. Everything the app's host decides on its own side of the bridge lives
 * here; a transport only moves bytes. This module is bundled for the engines, so it must not
 * pull the sdk or any Node module in behind it.
 */

/** A request as the emulator hands it to a transport, the host's header policy applied. */
export interface Outgoing {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

/** What a transport answers with. */
export interface Wire {
  status: number;
  headers: Record<string, string>;
  url: string;
  text: string;
}

/** Where the emulator's requests go: fixtures for `check`, the network for `live`. */
export interface Transport {
  fetch: (request: Outgoing) => PromiseLike<Wire>;
}

/** What the host knows about the source besides its script. */
export interface HostOptions {
  /** The user agent a request carries when the manifest's headers set none. */
  agent: string;
  /** The manifest's `all` and `api` headers, placeholders already filled. */
  headers?: Record<string, string>;
}

/** A request as a source hands it to `__host.fetch`. */
export interface ScriptRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

/** What `__host.fetch` resolves with. */
export interface ScriptResponse {
  status: number;
  headers: Record<string, string>;
  url: string;
  text: string;
}

/** The members of `__host` the emulator provides; `html` is the bridge's own. */
export interface EmulatedHost {
  fetch: (request: ScriptRequest) => Promise<ScriptResponse>;
}

/**
 * An error the way the app's host rejects with one: an `Error` of the script's own realm
 * with the failure's `code` attached.
 */
export function hostError(code: string, message: string): Error & { code: string } {
  const error = new Error(message) as Error & { code: string };
  error.code = code;
  return error;
}

/**
 * Re-creates a transport's failure as an error of this realm.
 *
 * A transport in another realm (Node, behind a vm) throws errors a source cannot
 * `instanceof Error`; the app's host never does that, so neither does this one.
 */
function rehome(error: unknown): Error {
  const failure = error as { code?: unknown; message?: unknown } | null;
  const message = String(failure?.message ?? error);
  return typeof failure?.code === "string" ? hostError(failure.code, message) : new Error(message);
}

/** Headers the host sets itself; a script's own values for them are dropped, as the app does. */
const OWNED = new Set(["user-agent", "accept-encoding", "content-length"]);

/**
 * `base` with `layer` laid over it, a header in `layer` replacing one in `base` whatever the
 * case of either name, the way the app's `SourceDescriptor.merged` does.
 */
export function merged(
  base: Record<string, string>,
  layer: Record<string, string>,
): Record<string, string> {
  const out = { ...base };
  for (const [name, value] of Object.entries(layer)) {
    for (const existing of Object.keys(out)) {
      if (existing.toLowerCase() === name.toLowerCase()) delete out[existing];
    }
    out[name] = value;
  }
  return out;
}

/**
 * Builds the outgoing request the way the app's `ScriptBridge.send` does: the manifest's
 * headers, then the script's own except the ones the host owns, then the host's user agent
 * when neither set one. The manifest may set the user agent; a script may not.
 */
function outgoing(request: ScriptRequest, options: HostOptions): Outgoing {
  const own = Object.entries(request.headers ?? {}).filter(
    ([name]) => !OWNED.has(name.toLowerCase()),
  );
  const headers = merged(options.headers ?? {}, Object.fromEntries(own));
  const agent = Object.keys(headers).some((name) => name.toLowerCase() === "user-agent");
  return {
    url: request.url,
    method: request.method ?? "GET",
    headers: agent ? headers : { ...headers, "user-agent": options.agent },
    ...(request.body === undefined ? {} : { body: request.body }),
  };
}

/** Makes the emulated `__host` members over `transport`. */
export function createHost(transport: Transport, options: HostOptions): EmulatedHost {
  return {
    fetch: (request) =>
      new Promise<ScriptResponse>((resolve, reject) => {
        transport.fetch(outgoing(request, options)).then(
          (wire) =>
            resolve({ status: wire.status, headers: wire.headers, url: wire.url, text: wire.text }),
          (error: unknown) => reject(rehome(error)),
        );
      }),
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
