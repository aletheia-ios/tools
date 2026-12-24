import { z } from "zod";

/** The HTTP statuses a fixture may answer with. */
const STATUS = { min: 100, max: 599 } as const;

/** How many requests a fixture answers before it is skipped; absent answers every one. */
const times = z.int().positive().optional();

/**
 * One canned response (contract §7): the first fixture in file order whose `match` is in the
 * request URL and is not used up answers, with `status` (200) and `headers` (none), and either
 * `body` (a string as-is, anything else as JSON) or `bodyBase64` (raw bytes).
 */
const FetchFixture = z
  .strictObject({
    match: z.string(),
    status: z.int().min(STATUS.min).max(STATUS.max).optional(),
    headers: z.record(z.string(), z.string()).optional(),
    body: z.unknown().optional(),
    bodyBase64: z.base64().optional(),
    times,
  })
  .refine((fixture) => (fixture.body === undefined) !== (fixture.bodyBase64 === undefined), {
    message: "needs exactly one of body and bodyBase64",
  });

/**
 * One page result (contract §7): `value` is what `web.evaluate` resolves with when `web` is in
 * the target's `url`, or its `baseURL` for an `{ html }` target. `inject` and `until` do not
 * run under `check`.
 */
const PageFixture = z.strictObject({ web: z.string(), value: z.json(), times });

/** `fixtures/smoke.json`: fetch and page fixtures in one array, in the order they answer. */
export const Fixtures = z.array(z.union([FetchFixture, PageFixture]));

/** One entry of `fixtures/smoke.json`. */
export type Fixture = z.infer<typeof Fixtures>[number];

/**
 * Parses `fixtures/smoke.json`.
 *
 * @returns the fixtures, or one line per problem, each naming the entry by index.
 */
export function parseFixtures(json: unknown): { fixtures: Fixture[] } | { problems: string[] } {
  const parsed = Fixtures.safeParse(json);
  if (parsed.success) return { fixtures: parsed.data };
  return {
    problems: parsed.error.issues.map(
      (issue) => `fixtures/smoke.json ${issue.path.join(".") || "root"}: ${issue.message}`,
    ),
  };
}
