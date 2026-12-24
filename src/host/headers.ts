/** Headers the host sets itself; a script's own values for them are dropped, as the app does. */
const OWNED = new Set(["user-agent", "accept-encoding", "content-length"]);

/** The name of a header in `headers` matching `name` whatever its case, or undefined. */
export function named(headers: Record<string, string>, name: string): string | undefined {
  const lower = name.toLowerCase();
  return Object.keys(headers).find((key) => key.toLowerCase() === lower);
}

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
    const existing = named(out, name);
    if (existing !== undefined) delete out[existing];
    out[name] = value;
  }
  return out;
}

/**
 * The headers a request goes out with, the way the app's `ScriptBridge.send` builds them: the
 * manifest's, then the script's own except the ones the host owns, then `agent` when neither
 * set a user agent. The manifest may set the user agent; a script may not.
 */
export function requestHeaders(
  manifest: Record<string, string>,
  script: Record<string, string>,
  agent: string,
): Record<string, string> {
  const own = Object.entries(script).filter(([name]) => !OWNED.has(name.toLowerCase()));
  const headers = merged(manifest, Object.fromEntries(own));
  return named(headers, "user-agent") === undefined ? { ...headers, "user-agent": agent } : headers;
}
