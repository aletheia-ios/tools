import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import vm from "node:vm";
import type { Request, Response, Revalidating, Source } from "@aletheia-ios/sdk/types";
import { buildOne } from "@/commands/build";
import { OWN_ROOT, type Package, type Repo } from "@/context";
import { CliError, info, warn } from "@/lib/log";
import { choose, declaredHosts, declares, follow, LIVE_AGENT } from "@/lib/mirrors";

/** The exported source as `live` calls it: the contract plus revalidation when present. */
type LiveSource = Source & Partial<Revalidating>;

/** How many search results are listed before the walk moves on. */
const PREVIEW = 5;

/**
 * The globals JavaScriptCore has that a bare Node vm context does not.
 *
 * Exactly these two and no more. The engine on the phone provides `atob` and `btoa` but not
 * `TextEncoder`, `fetch` or `URL`, so adding these keeps `live` honest while leaving the rest
 * absent, which is what makes a source that assumes them fail here rather than on a device.
 */
export const ENGINE_GLOBALS = { atob, btoa };

/**
 * Evaluates the bundle in a node vm with a real network behind `__host.fetch`.
 *
 * The manifest's `hosts` allowlist, mirrors included, is enforced on every redirect hop the way
 * the app enforces it, so a source that reaches somewhere it did not declare fails here too,
 * and a POST the site moved fails as moved rather than as whatever the dropped body earns. The
 * html bridge is the same bundle `check` runs, so a selector cannot behave differently between
 * the two.
 */
function evaluate(bundle: string, hosts: string[]): LiveSource {
  const context = vm.createContext({ console, ...ENGINE_GLOBALS });
  // the same bundle `check` runs under JavaScriptCore, so a selector behaves identically here
  vm.runInContext(readFileSync(join(OWN_ROOT, "dist", "html-bridge.js"), "utf8"), context);
  Object.assign(context, {
    __host: {
      async fetch(request: Request): Promise<Response> {
        const { hostname } = new URL(request.url);
        if (!declares(hostname, hosts)) {
          throw new Error(`host not allowed by source.json: ${hostname}`);
        }
        const response = await follow(
          {
            url: request.url,
            method: request.method ?? "GET",
            headers: { "user-agent": LIVE_AGENT, ...(request.headers ?? {}) },
            ...(request.body === undefined ? {} : { body: request.body }),
          },
          hosts,
        );
        return {
          status: response.status,
          headers: Object.fromEntries(response.headers),
          url: response.url,
          text: await response.text(),
        };
      },
      html: context.__html,
    },
  });
  vm.runInContext(bundle, context);
  return context.__source as LiveSource;
}

/** What one `live` run walks: a series slug or `-`, the search text, and an optional mirror. */
export interface LiveRun {
  series: string;
  text: string;
  mirror?: string | undefined;
}

/**
 * The `live` command: builds one package and walks it against the live site in node.
 *
 * Picks the base URL first: `mirror` when given, otherwise the first of `baseURL` and its
 * mirrors that answers, as the app's failover does, and passes it to every call as
 * `ctx.baseURL`. Then searches for `text`, opens `series` (or the first result when it is `-`), lists its
 * chapters, revalidates when the source can, and fetches the first chapter's pages,
 * printing a summary of each step. This is how a port is compared with what the app shows
 * today; it is never part of `check`.
 *
 * @throws `CliError` when the search returns nothing to open.
 */
export async function live(
  repo: Repo,
  pkg: Package,
  { series, text, mirror }: LiveRun,
): Promise<void> {
  const { path } = await buildOne(repo, pkg);
  const source = evaluate(await readFile(path, "utf8"), declaredHosts(pkg.manifest));
  const { active, notes } = await choose(pkg.manifest, mirror);
  for (const note of notes) warn(note);
  info(`base: ${active}`);
  const ctx = { settings: {}, baseURL: active };
  const started = Date.now();

  const search = await source.search(
    { text, filters: [], sort: null, cursor: null, route: null },
    ctx,
  );
  info(`search "${text}": ${search.items.length} results, next=${search.next}`);
  for (const item of search.items.slice(0, PREVIEW)) info(`  ${item.slug}  ${item.title}`);

  const slug = series === "-" ? search.items[0]?.slug : series;
  if (slug === undefined) throw new CliError(["nothing to open - no results"]);

  const details = await source.details(slug, ctx);
  info(`details: ${details.title} [${details.classification}, ${details.publication}]`);
  info(
    `  ${details.covers.length} covers, ${details.tags.length} tags, authors ${details.authors.join(", ")}`,
  );

  const chapters = await source.chapters(slug, ctx);
  info(`chapters: ${chapters.length}`);
  const [first] = chapters;
  if (first !== undefined) {
    info(`  first: #${first.number} "${first.title}" ${first.language} by ${first.scanlator}`);
    if (source.chaptersChanged) {
      const revalidation = await source.chaptersChanged(slug, chapters.length, ctx);
      info(`revalidate with stored=${chapters.length}: ${revalidation.kind}`);
    }
    const pages = await source.content(slug, first.slug, ctx);
    info(`content: ${pages.length} pages, first ${pages[0]?.url ?? "-"}`);
  }
  info(`done in ${Date.now() - started} ms`);
}
