import { hostError } from "./errors";
import { hostOf } from "./hosts";

/** What `web.evaluate` loads: a URL, or a document served as if from `baseURL`. */
export type PageTarget = { url: string } | { html: string; baseURL: string };

/** `web.evaluate`'s options once checked, the timeout filled in. */
export interface PageOptions {
  inject: string;
  until?: string;
  timeout: number;
}

/** The default page timeout and the most a source may ask for, in ms (contract §4). */
export const PAGE_TIMEOUT = { default: 20000, max: 30000 } as const;

/** A `parse` error for a malformed `web.evaluate` argument, naming the field. */
function malformed(field: string, problem: string): Error {
  return hostError("parse", `web.evaluate ${field} ${problem}`);
}

/** A string field of `value`, undefined when absent; throws `parse` when it is not a string. */
function text(value: Record<string, unknown>, field: string): string | undefined {
  const found = value[field];
  if (found === undefined) return undefined;
  if (typeof found !== "string") throw malformed(field, "is not a string");
  return found;
}

/**
 * The target as the host loads it, and the host that loads as its main frame.
 *
 * @throws `parse` unless exactly one of `url` and `html` is given, with a `baseURL` beside
 *   `html`, and every URL has a host.
 */
export function pageTarget(value: unknown): { target: PageTarget; host: string } {
  if (typeof value !== "object" || value === null) throw malformed("target", "is not an object");
  const fields = value as Record<string, unknown>;
  const url = text(fields, "url");
  const html = text(fields, "html");
  if ((url === undefined) === (html === undefined)) {
    throw malformed("target", "needs exactly one of url and html");
  }
  const address = url ?? text(fields, "baseURL");
  const host = address === undefined ? null : hostOf(address);
  if (host === null) throw malformed(url === undefined ? "baseURL" : "url", "is not a URL");
  const target = url === undefined ? { html: html as string, baseURL: address as string } : { url };
  return { target, host };
}

/**
 * The options as the host runs them.
 *
 * @throws `parse` when `inject` is missing, `until` is not a string, or `timeout` is not a
 *   number above 0 and at most 30000.
 */
export function pageOptions(value: unknown): PageOptions {
  if (typeof value !== "object" || value === null) throw malformed("options", "is not an object");
  const fields = value as Record<string, unknown>;
  const inject = text(fields, "inject");
  if (inject === undefined) throw malformed("inject", "is missing");
  const until = text(fields, "until");
  const timeout = fields.timeout ?? PAGE_TIMEOUT.default;
  if (
    typeof timeout !== "number" ||
    !Number.isFinite(timeout) ||
    timeout <= 0 ||
    timeout > PAGE_TIMEOUT.max
  ) {
    throw malformed("timeout", `must be a number above 0 and at most ${PAGE_TIMEOUT.max}`);
  }
  return until === undefined ? { inject, timeout } : { inject, until, timeout };
}

/**
 * Shares one load between identical calls in flight, as the app does per (slug, target,
 * inject, until): a second call while the first is pending gets the first one's promise.
 */
export function singleFlight<T>(): (key: string, start: () => Promise<T>) => Promise<T> {
  const pending = new Map<string, Promise<T>>();
  return (key, start) => {
    const running = pending.get(key);
    if (running !== undefined) return running;
    const started = start();
    pending.set(key, started);
    const clear = (): void => {
      pending.delete(key);
    };
    started.then(clear, clear);
    return started;
  };
}
