import { utf8Length } from "./bytes";
import { hostError } from "./errors";

/** The store's limits, as the app enforces them per source (contract §3). */
export const STORE_LIMITS = {
  /** A key's length in UTF-16 code units, `.length`. An empty key is allowed. */
  keyUTF16Units: 128,
  /** A value's length in UTF-8 bytes. */
  valueUTF8Bytes: 65536,
  /** Keys a source holds at once, not counting expired ones. */
  liveKeys: 64,
} as const;

/** Milliseconds in a second, for `ttlSeconds`. */
const MS = 1000;

/** One stored value and when it stops reading, in the host's clock; null for never. */
interface Entry {
  value: string;
  expiresAt: number | null;
}

/** The `__host.store` members. */
export interface Store {
  get: (key: string) => string | null;
  set: (key: string, value: string, ttlSeconds?: number | null) => void;
  remove: (key: string) => void;
}

/** Throws `parse` naming `field` unless `key` is a string within the key limit. */
function checkKey(key: unknown): asserts key is string {
  if (typeof key !== "string") throw hostError("parse", "store key is not a string");
  if (key.length > STORE_LIMITS.keyUTF16Units) {
    throw hostError("parse", `store key is over ${STORE_LIMITS.keyUTF16Units} UTF-16 units`);
  }
}

/** The moment a value set at `at` expires, or null; throws `parse` for a bad `ttlSeconds`. */
function expiry(at: number, ttlSeconds: unknown): number | null {
  if (ttlSeconds === undefined || ttlSeconds === null) return null;
  if (typeof ttlSeconds !== "number" || !Number.isFinite(ttlSeconds) || ttlSeconds <= 0) {
    throw hostError("parse", "store ttlSeconds must be a finite number above 0");
  }
  return at + ttlSeconds * MS;
}

/**
 * An in-memory `__host.store` for one source, as the app's `source_state` behaves.
 *
 * A value set with `ttlSeconds` reads null once `clock()` reaches its expiry. Expired entries
 * are pruned before the key count is checked, and replacing a key never counts as a new one.
 * Anything over a limit, or a key or value that is not a string, throws `parse` naming the
 * field and changes nothing.
 */
export function createStore(clock: () => number): Store {
  const entries = new Map<string, Entry>();
  const live = (key: string, at: number): Entry | undefined => {
    const entry = entries.get(key);
    if (entry?.expiresAt !== null && entry !== undefined && at >= entry.expiresAt) {
      entries.delete(key);
      return undefined;
    }
    return entry;
  };

  return {
    get(key) {
      checkKey(key);
      return live(key, clock())?.value ?? null;
    },
    set(key, value, ttlSeconds) {
      const at = clock();
      checkKey(key);
      if (typeof value !== "string") throw hostError("parse", "store value is not a string");
      if (utf8Length(value) > STORE_LIMITS.valueUTF8Bytes) {
        throw hostError("parse", `store value is over ${STORE_LIMITS.valueUTF8Bytes} UTF-8 bytes`);
      }
      const expiresAt = expiry(at, ttlSeconds);
      for (const stored of [...entries.keys()]) live(stored, at);
      if (!entries.has(key) && entries.size >= STORE_LIMITS.liveKeys) {
        throw hostError("parse", `store key count is over ${STORE_LIMITS.liveKeys}`);
      }
      entries.set(key, { value, expiresAt });
    },
    remove(key) {
      checkKey(key);
      entries.delete(key);
    },
  };
}
