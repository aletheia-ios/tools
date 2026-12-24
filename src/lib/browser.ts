// biome-ignore lint/correctness/noUnresolvedImports: re-exported through `export *`, which biome does not follow
import type { Browser, BrowserContext, Page, Route } from "playwright-core";
import type { PageOptions, PageTarget } from "@/host/web";
import { declares } from "@/lib/mirrors";

/** Where an evaluation leaves `inject`'s promise on the page, under a name no site uses. */
const RESULT = "__aletheiaInjected";

/** How often `until` is polled, in ms. */
const POLL_MS = 100;

/** An error with the host code the emulator rejects the script's call with. */
function coded(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

/**
 * `inject` as the app runs it: the body of an async function, started at document start in
 * the page's own world, its promise kept where the evaluator can read it (contract §4).
 * A syntax error leaves nothing there, which `evaluate` reports.
 */
function initScript(inject: string): string {
  return `window[${JSON.stringify(RESULT)}] = (async function () {\n${inject}\n})();`;
}

/** The page browser `live` hands to the emulator, and how to shut it when the walk is done. */
export interface PageBrowser {
  evaluate: (target: PageTarget, options: PageOptions) => Promise<string | undefined>;
  close: () => Promise<void>;
}

/**
 * `web.evaluate` for `live`, in headless Chromium through Playwright.
 *
 * One browser context serves the whole run, as the app's persistent per-source data store
 * does, so a clearance cookie one page earns is there for the next. Only a main-frame
 * navigation is held to `hosts`; subresources load from anywhere, as in a browser. An `{ html }`
 * target is served as the response to its `baseURL`. Chromium starts on the first call.
 *
 * Rejects with `timedOut` past the timeout, `forbiddenHost` when the main frame is sent to
 * an undeclared host, and `parse` when `inject` or `until` throws or does not compile.
 */
export function pageBrowser(hosts: string[], agent: string): PageBrowser {
  let starting: Promise<{ browser: Browser; context: BrowserContext }> | null = null;
  const start = () => {
    starting ??= (async () => {
      const { chromium } = await import("playwright-core");
      const browser = await chromium.launch({ headless: true }).catch((error: unknown) => {
        throw new Error(
          `could not start Chromium for web.evaluate - run \`pnpm exec playwright-core install chromium-headless-shell\`\n${String(error)}`,
        );
      });
      return { browser, context: await browser.newContext({ userAgent: agent }) };
    })();
    return starting;
  };

  return {
    async evaluate(target, options) {
      const { context } = await start();
      const page = await context.newPage();
      try {
        return await within(options.timeout, run(page, target, options, hosts));
      } finally {
        await page.close();
      }
    },
    async close() {
      if (starting !== null) await (await starting).browser.close();
    },
  };
}

/** `work`, or a `timedOut` rejection once `timeout` ms pass first. */
async function within<T>(timeout: number, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(coded("timedOut", `page did not answer in ${timeout} ms`)),
      timeout,
    );
  });
  // the loser of the race still settles once the page closes; nobody is waiting for it
  work.catch(() => undefined);
  try {
    return await Promise.race([work, expired]);
  } finally {
    clearTimeout(timer);
  }
}

/** One evaluation as `guard` sees it: the page, its target, the hosts and where refusals go. */
interface Guarded {
  page: Page;
  target: PageTarget;
  hosts: string[];
  refuse: (host: string) => void;
}

/**
 * Holds the main frame to `hosts`, redirects included.
 *
 * Playwright routes only the first request of a navigation and lets Chromium follow its
 * redirects unseen, so a main-frame request is fetched here without following, and a
 * `Location` on an undeclared host is refused before Chromium goes there. `refuse` gets the
 * host either way. Subresources pass untouched.
 */
async function guard(route: Route, { page, target, hosts, refuse }: Guarded): Promise<void> {
  const request = route.request();
  if (!(request.isNavigationRequest() && request.frame() === page.mainFrame())) {
    await route.continue();
    return;
  }
  const url = new URL(request.url());
  if (!declares(url.hostname, hosts)) {
    refuse(url.hostname);
    await route.abort("blockedbyclient");
    return;
  }
  if ("html" in target && url.href === new URL(target.baseURL).href) {
    await route.fulfill({ status: 200, contentType: "text/html", body: target.html });
    return;
  }
  const response = await route.fetch({ maxRedirects: 0 });
  const { location } = response.headers();
  const next = location === undefined ? null : new URL(location, url).hostname;
  if (next !== null && !declares(next, hosts)) {
    refuse(next);
    await route.abort("blockedbyclient");
    return;
  }
  await route.fulfill({ response });
}

/** Loads `target` with `inject` in place and resolves with the answer as JSON text. */
async function run(
  page: Page,
  target: PageTarget,
  options: PageOptions,
  hosts: string[],
): Promise<string | undefined> {
  let refuse: (host: string) => void = () => undefined;
  const refused = new Promise<never>((_, reject) => {
    refuse = (host) => reject(coded("forbiddenHost", host));
  });
  refused.catch(() => undefined);
  await page.route("**/*", (route) => guard(route, { page, target, hosts, refuse }));
  await page.addInitScript(initScript(options.inject));
  const answer = async (): Promise<string | undefined> => {
    try {
      await page.goto("url" in target ? target.url : target.baseURL, {
        waitUntil: "commit",
        timeout: 0,
      });
      if (options.until !== undefined) {
        const handle = await page.waitForFunction(options.until, undefined, {
          polling: POLL_MS,
          timeout: 0,
        });
        return await handle.evaluate((value) => JSON.stringify(value));
      }
      // runs inside Chromium, where node's coverage cannot see it
      /* v8 ignore start */
      return await page.evaluate(async (name) => {
        const pending = (globalThis as unknown as Record<string, Promise<unknown> | undefined>)[
          name
        ];
        if (pending === undefined) throw new Error("inject did not compile");
        return JSON.stringify(await pending);
      }, RESULT);
      /* v8 ignore stop */
    } catch (error) {
      throw coded("parse", error instanceof Error ? error.message : String(error));
    }
  };
  const work = answer();
  work.catch(() => undefined);
  return await Promise.race([work, refused]);
}
