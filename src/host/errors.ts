/** An `Error` carrying the failure's code, the way the app's host rejects with one. */
export type HostError = Error & { code: string };

/**
 * An error the way the app's host raises one: an `Error` of the script's own realm with the
 * failure's `code` attached (contract, Errors).
 */
export function hostError(code: string, message: string): HostError {
  const error = new Error(message) as HostError;
  error.code = code;
  return error;
}

/**
 * Re-creates a transport's failure as an error of this realm.
 *
 * A transport in another realm (Node, behind a vm) throws errors a source cannot
 * `instanceof Error`; the app's host never does that, so neither does this one.
 */
export function rehome(error: unknown): Error {
  const failure = error as { code?: unknown; message?: unknown } | null;
  const message = String(failure?.message ?? error);
  return typeof failure?.code === "string" ? hostError(failure.code, message) : new Error(message);
}
