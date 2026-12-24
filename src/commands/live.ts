import { readFile } from "node:fs/promises";
import { buildOne } from "@/commands/build";
import type { Package, Repo } from "@/context";
import { type LiveSource, liveSource } from "@/lib/live-host";
import { CliError, info, warn } from "@/lib/log";
import { choose, declaredHosts, scriptHeaders } from "@/lib/mirrors";

/** How many search results are listed before the walk moves on. */
const PREVIEW = 5;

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
  const { active, notes } = await choose(pkg.manifest, mirror);
  for (const note of notes) warn(note);
  info(`base: ${active}`);
  const settings: Record<string, string> = {};
  const { source, close } = liveSource(await readFile(path, "utf8"), {
    hosts: declaredHosts(pkg.manifest),
    headers: scriptHeaders(pkg.manifest, active, settings),
    baseURL: active,
  });
  try {
    await walk(source, { series, text }, { settings, baseURL: active });
  } finally {
    await close();
  }
}

/** The calls `live` makes, in order, printing a summary of each. */
async function walk(
  source: LiveSource,
  { series, text }: Pick<LiveRun, "series" | "text">,
  ctx: { settings: Record<string, string>; baseURL: string },
): Promise<void> {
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
