import { createReadStream, existsSync, type FSWatcher, watch } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { networkInterfaces } from "node:os";
import { extname, join, normalize } from "node:path";
import { indexes, loadLists } from "@/commands/indexes";
import { pack } from "@/commands/pack";
import { site, sitePath } from "@/commands/site";
import { loadPackages, type Repo } from "@/context";
import { CliError, info, report } from "@/lib/log";

/** Content types for what `dist/` holds; anything else is served as octet-stream. */
const TYPES: Record<string, string> = {
  ".json": "application/json",
  ".png": "image/png",
  ".althsource": "application/zip",
  ".js": "text/javascript",
  ".html": "text/html; charset=utf-8",
};

/** Leading `../` segments left after normalisation, which would escape `dist/`. */
const TRAVERSAL = /^(\.\.[/\\])+/;

/** How long after the last change to wait before rebuilding, so an editor's save burst is one build. */
const DEBOUNCE_MS = 300;

const OK = 200;
const NOT_MODIFIED = 304;
const NOT_FOUND = 404;

/** Base 16, so the validator stays short. */
const HEX = 16;

/** A running dev server: the URL it prints and a way to stop it. */
export interface Serving {
  url: string;
  close: () => Promise<void>;
}

/**
 * Packs and indexes the whole repository, reporting failures instead of throwing.
 *
 * A broken package while serving is a message on stderr, not a dead server; the previous
 * build stays served until the next successful one. Packs and indexes in debug mode, so
 * what the app installs from here never collides with the published packages.
 */
async function rebuild(repo: Repo): Promise<void> {
  try {
    const packages = await loadPackages(repo);
    await pack(repo, packages, true);
    await indexes(repo, packages, true);
    await site(repo, packages);
  } catch (error) {
    report(error);
  }
}

/** The first non-internal IPv4 address, which is what a phone on the same wifi can reach. */
function lanAddress(): string {
  for (const list of Object.values(networkInterfaces())) {
    for (const iface of list ?? []) {
      if (iface.family === "IPv4" && !iface.internal) return iface.address;
    }
  }
  return "127.0.0.1";
}

/**
 * The file under `dist/` a request names, or null when it names nothing servable.
 *
 * A directory resolves to its `index.html` when it has one, the way Pages will serve the
 * generated site. Null covers a missing file, a directory without one, a path that would
 * escape `dist/`, and a URL that does not decode.
 */
async function resolveFile(dist: string, url: string): Promise<string | null> {
  let path: string;
  try {
    path = normalize(decodeURIComponent(url)).replace(TRAVERSAL, "");
  } catch {
    return null;
  }
  const target = join(dist, path);
  if (!(target.startsWith(dist) && existsSync(target))) return null;
  const file = (await stat(target)).isDirectory() ? join(target, "index.html") : target;
  if (!(existsSync(file) && (await stat(file)).isFile())) return null;
  return file;
}

/**
 * A validator for the file as it is right now, from its size and modification time.
 *
 * Every rebuild rewrites the file, so the value changes and a conditional request gets the new
 * bytes. Between rebuilds it is stable, which is the only case that answers 304.
 */
function etagOf(size: number, mtimeMs: number): string {
  return `"${size.toString(HEX)}-${Math.trunc(mtimeMs).toString(HEX)}"`;
}

/** Whether the request already holds this version. A client may offer several. */
function offers(header: string | undefined, etag: string): boolean {
  if (header === undefined) return false;
  return header.split(",").some((candidate) => candidate.trim() === etag);
}

/**
 * A static server over `dist/`.
 *
 * Sends `cache-control: no-store` so nothing holds on to a dev build, alongside an `ETag` so a
 * client that asks can still be told nothing changed. The two are not in tension: `no-store`
 * governs whether a copy may be kept, the validator governs whether a fetch has to transfer.
 */
function fileServer(dist: string): Server {
  return createServer(async (request, response) => {
    const file = await resolveFile(dist, request.url ?? "/");
    if (file === null) {
      response.writeHead(NOT_FOUND).end();
      return;
    }
    const { size, mtimeMs } = await stat(file);
    const etag = etagOf(size, mtimeMs);
    if (offers(request.headers["if-none-match"], etag)) {
      response.writeHead(NOT_MODIFIED, { etag, "cache-control": "no-store" }).end();
      return;
    }
    response.writeHead(OK, {
      "content-type": TYPES[extname(file)] ?? "application/octet-stream",
      "cache-control": "no-store",
      "content-length": size,
      etag,
    });
    createReadStream(file).pipe(response);
  });
}

/** Watches `packages/` and `lists/` and rebuilds once per burst of changes. */
function watchRepo(repo: Repo): FSWatcher[] {
  let timer: NodeJS.Timeout | null = null;
  const trigger = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      info("change detected, rebuilding");
      rebuild(repo).catch(report);
    }, DEBOUNCE_MS);
  };
  return [
    watch(repo.packages, { recursive: true }, trigger),
    watch(repo.lists, { recursive: true }, trigger),
  ];
}

/**
 * Binds the port and reports the one it got, since port 0 picks a free one.
 *
 * A busy port is the common way this fails and it arrives as an `error` event rather than a
 * rejection, so without this it surfaces as an unhandled event and a stack trace.
 *
 * @throws `CliError` naming the port when something already holds it.
 */
async function listen(server: Server, port: number): Promise<number> {
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "0.0.0.0", () => {
        server.removeListener("error", reject);
        resolve();
      });
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") {
      throw new CliError([`port ${port} is already in use - pass --port <n> to pick another`], {
        cause: error,
      });
    }
    throw error;
  }
  const address = server.address();
  return typeof address === "object" && address !== null ? address.port : port;
}

/**
 * The `serve` command: packs, indexes, serves `dist/` on the lan and rebuilds on change.
 *
 * Binds every interface and prints the lan URL of each list's `index.json`, which is what
 * the app's developer list points at. Port 0 binds a free port. Resolves once listening;
 * the returned `close` stops the watchers and the server, dropping open connections.
 *
 * @throws `CliError` when there is no `lists/` directory, or when the port is taken.
 */
export async function serve(repo: Repo, port: number): Promise<Serving> {
  const lists = await loadLists(repo);
  await rebuild(repo);
  const server = fileServer(repo.dist);
  const watchers = watchRepo(repo);

  let bound: number;
  try {
    bound = await listen(server, port);
  } catch (error) {
    for (const watcher of watchers) watcher.close();
    throw error;
  }
  const url = `http://${lanAddress()}:${bound}/`;
  info(`serving ${repo.dist} on ${url}`);
  for (const list of lists) {
    info(`  ${list.name}: ${url}${list.target}/index.json`);
    if (existsSync(sitePath(repo, list.target)))
      info(`  ${" ".repeat(list.name.length)}  ${url}${list.target}/site/`);
  }

  return {
    url,
    close: () => {
      for (const watcher of watchers) watcher.close();
      const closed = new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      // close() waits on any response still being read; a stopped dev server owes it nothing
      server.closeAllConnections();
      return closed;
    },
  };
}
