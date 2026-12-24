import type { SourceManifest } from "@aletheia-ios/sdk/types";
import { merged } from "@/host/emulator";

/** The user agent every request from `live` carries, the probe included. */
export const LIVE_AGENT = "aletheia-tools live";

/** Redirect hops followed before a request is given up on, matching the app's cap. */
const MAX_HOPS = 10;

/** How long a mirror probe waits before calling the origin dead. */
const PROBE_TIMEOUT_MS = 10_000;

/** The redirect statuses, by name. */
const STATUS = {
  movedPermanently: 301,
  found: 302,
  seeOther: 303,
  temporaryRedirect: 307,
  permanentRedirect: 308,
};

/** Statuses after which a POST is resent as a GET with its body dropped, per the Fetch spec. */
const DEMOTING = new Set([STATUS.movedPermanently, STATUS.found, STATUS.seeOther]);

/** 3xx statuses that carry a `Location` to follow. */
const REDIRECTS = new Set([...DEMOTING, STATUS.temporaryRedirect, STATUS.permanentRedirect]);

/** Trailing slashes a base URL may carry, dropped before `${baseURL}` is filled. */
const TRAILING_SLASHES = /\/+$/;

/** The first status of the 5xx range, where a probe calls the origin dead. */
const SERVER_ERROR = 500;

/** A request refused by the redirect policy, with the code the app rejects the script's fetch with. */
export class HostRefusal extends Error {
  readonly code: "forbiddenHost" | "moved";

  constructor(code: "forbiddenHost" | "moved", message: string) {
    super(message);
    this.name = "HostRefusal";
    this.code = code;
  }
}

/** Whether `host` is one of `hosts` or a subdomain of one, the way the app matches. */
export function declares(host: string, hosts: string[]): boolean {
  const lower = host.toLowerCase();
  return hosts.some((entry) => {
    const declared = entry.toLowerCase();
    return lower === declared || lower.endsWith(`.${declared}`);
  });
}

/** The literal URLs a source can run against: `baseURL` first, then its mirrors in order. */
export function candidates(manifest: SourceManifest): string[] {
  return [manifest.baseURL, ...(manifest.mirrors ?? [])].filter((url) => !url.startsWith("${"));
}

/** `hosts` plus the host of every literal mirror, which count as declared, without repeats. */
export function declaredHosts(manifest: SourceManifest): string[] {
  const mirrors = (manifest.mirrors ?? [])
    .filter((url) => !url.startsWith("${"))
    .map((url) => new URL(url).hostname);
  return [...new Set([...manifest.hosts, ...mirrors])];
}

/** Fills `${baseURL}` with the active base URL, leaving any other placeholder as written. */
export function withBase(template: string, base: string): string {
  return template.replaceAll("${baseURL}", base.replace(TRAILING_SLASHES, ""));
}

/** A placeholder still unfilled after settings and the base URL went in. */
const PLACEHOLDER = "${";

/**
 * The manifest's headers for a script's own requests, as the app's `SourceDescriptor` builds
 * them: `all` under `api`, each value with its `${settingId}` placeholders filled from
 * `settings` and `${baseURL}` from `base`, and any value still holding a placeholder dropped.
 */
export function scriptHeaders(
  manifest: SourceManifest,
  base: string,
  settings: Record<string, string>,
): Record<string, string> {
  const fill = (value: string): string => {
    let out = value;
    for (const [id, setting] of Object.entries(settings)) {
      if (setting !== "") out = out.replaceAll(`\${${id}}`, setting);
    }
    return withBase(out, base);
  };
  const layered = merged(manifest.headers?.all ?? {}, manifest.headers?.api ?? {});
  return Object.fromEntries(
    Object.entries(layered)
      .map(([name, value]) => [name, fill(value)] as const)
      .filter(([, value]) => !value.includes(PLACEHOLDER)),
  );
}

/** Headers that carry the credential, which never follow a redirect to another host. */
const CREDENTIALS = ["cookie", "authorization"];

/** `headers` without any of `names`, which are lowercase, whatever case the headers use. */
function without(headers: Record<string, string>, names: string[]): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).filter(([name]) => !names.includes(name.toLowerCase())),
  );
}

/** One request as `live` sends it. */
export interface Outgoing {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

/**
 * The request a redirect hop sends next, under the app's policy (see `follow`).
 *
 * @throws `HostRefusal` when the policy refuses the hop.
 */
function redirected(current: Outgoing, status: number, next: URL, hosts: string[]): Outgoing {
  const from = new URL(current.url).hostname;
  if (!declares(next.hostname, hosts)) {
    throw new HostRefusal("forbiddenHost", `redirected to ${next.hostname}`);
  }
  if (next.hostname !== from && current.method !== "GET") {
    throw new HostRefusal("moved", `${current.method} ${current.url} moved to ${next.origin}`);
  }
  const demoted = DEMOTING.has(status) && current.method === "POST";
  const dropped = [
    ...(demoted ? ["content-type"] : []),
    ...(next.hostname === from ? [] : CREDENTIALS),
  ];
  const headers = without(current.headers, dropped);
  return demoted
    ? { url: next.href, method: "GET", headers }
    : { ...current, url: next.href, headers };
}

/**
 * Sends `request`, following redirects under the app's policy.
 *
 * A hop to the same host is followed as the Fetch spec says. A hop to another declared host
 * is followed for a GET without the Cookie and Authorization headers; a POST fails as
 * `moved`, since the spec would resend it as a GET without its body. A POST resent as a GET
 * loses its Content-Type with the body. A hop to an undeclared host fails as `forbiddenHost`.
 * All as the app's `ScriptBridge.redirect` does.
 *
 * @throws `HostRefusal` for a refused hop or too many of them, plus whatever `fetch` throws.
 */
export async function follow(request: Outgoing, hosts: string[]): Promise<Response> {
  let current = request;
  for (let hop = 0; hop <= MAX_HOPS; hop += 1) {
    const response = await fetch(current.url, {
      method: current.method,
      headers: current.headers,
      redirect: "manual",
      ...(current.body === undefined ? {} : { body: current.body }),
    });
    const location = response.headers.get("location");
    if (!(REDIRECTS.has(response.status) && location)) return response;

    current = redirected(current, response.status, new URL(location, current.url), hosts);
  }
  throw new HostRefusal("forbiddenHost", `more than ${MAX_HOPS} redirects from ${request.url}`);
}

/** What a probe of one base URL found. */
export type Health =
  | { kind: "healthy"; status: number }
  | { kind: "moved"; to: string }
  | { kind: "dead"; reason: string };

/**
 * Probes one base URL the way the app's health ping does: the manifest's `pingURL` with
 * `${baseURL}` filled, redirects not followed.
 *
 * Only a redirect to another host, a 5xx or no answer at all counts against it. A 4xx is an
 * answer from a live origin, often a bot check, so it does not.
 */
export async function probe(manifest: SourceManifest, base: string): Promise<Health> {
  const url = withBase(manifest.pingURL ?? base, base);
  try {
    const response = await fetch(url, {
      headers: { "user-agent": LIVE_AGENT },
      redirect: "manual",
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    const location = response.headers.get("location");
    if (REDIRECTS.has(response.status) && location) {
      const next = new URL(location, url);
      if (next.hostname !== new URL(url).hostname) return { kind: "moved", to: next.origin };
    }
    if (response.status >= SERVER_ERROR) return { kind: "dead", reason: `${response.status}` };
    return { kind: "healthy", status: response.status };
  } catch (error) {
    return { kind: "dead", reason: error instanceof Error ? error.message : String(error) };
  }
}

/** The base URL a run uses, and one line per mirror it passed over. */
export interface Choice {
  active: string;
  notes: string[];
}

/**
 * Picks the base URL to run against, as the app's failover does.
 *
 * A pinned mirror is used whatever its health, with a note when it is unhealthy. Otherwise
 * the first healthy candidate in manifest order wins; when none is, the primary stays.
 */
export async function choose(
  manifest: SourceManifest,
  pinned: string | undefined,
  check: (base: string) => Promise<Health> = (base) => probe(manifest, base),
): Promise<Choice> {
  const notes: string[] = [];
  const describe = (base: string, health: Health): string =>
    health.kind === "moved"
      ? `${base} moved to ${health.to}`
      : `${base} is down (${health.kind === "dead" ? health.reason : health.status})`;

  if (pinned !== undefined) {
    const health = await check(pinned);
    if (health.kind !== "healthy") notes.push(`pinned ${describe(pinned, health)}`);
    return { active: pinned, notes };
  }

  const all = candidates(manifest);
  for (const base of all) {
    const health = await check(base);
    if (health.kind === "healthy") return { active: base, notes };
    notes.push(describe(base, health));
  }
  return { active: all[0] ?? manifest.baseURL, notes: [...notes, "no mirror answered"] };
}
