# @aletheia-ios/tools

The `aletheia` command. Turns a repository of source packages into `.althsource` files and the
`index.json` a source list publishes. Runs on a Mac or in CI, never on a phone - the on-device
half is [`@aletheia-ios/sdk`](https://github.com/aletheia-ios/sdk).

```sh
pnpm add -D @aletheia-ios/tools
```

```
usage: aletheia <command> [options]

  build [--only <slug>]     bundle each package's src/index.ts to dist/build/<slug>/main.js
  check [--only <slug>]     typecheck, build, verify exports and run fixtures under JavaScriptCore
  pack  [--only <slug>]     build, rasterise the icon and zip to dist/packages/<slug>-v<version>.althsource
  index                     write dist/<target>/index.json for every list in lists/
  site                      write dist/<target>/site/ - the page a reader adds the list from
  serve [--port <n>]        pack, index, serve dist/ on the lan and rebuild on change
  new <slug> [--name <n>]   scaffold packages/<slug> from the template
  live <slug> <series|-> [query] [--mirror <url>]
                            run a package against the live site in node and print what it returns,
                            on the given mirror or the first of baseURL and its mirrors that answers
```

## A repository

```
my-sources/
  packages/
    mangadex/        source.json  filters.json  icon.svg  src/index.ts  fixtures/smoke.json
    ...
  lists/
    main.json        { "name": "My Sources", "target": "main", "sources": ["mangadex"] }
  dist/              generated
```

A list may also carry `"url"`, where that target's `index.json` will be served once deployed,
and `"adult": true`. Only `site` reads them: the first is what the deep link and QR point at,
the second puts an age gate in front of the page.

`aletheia` finds the nearest `packages/` above the working directory. Every package folder
name is its slug and must match `source.json`.

## What each command guarantees

**build** - one esbuild IIFE per package, ES2022, no Node or DOM assumptions, ending with the
source object on `globalThis.__source`. Fails if the bundle pulled in zod, which means a source
imported `@aletheia-ios/sdk/schemas`.

**check** - `tsc` per package when TypeScript is installed in the repository, then build, then
the bundle is evaluated in the `jsc` shell inside `JavaScriptCore.framework` - the engine the
phone runs, not Node. Verifies the four required exports, reports which optional ones exist,
and if `fixtures/smoke.json` is present runs search, details, chapters and content against
canned responses. A Web API the bundle assumed and the phone lacks fails here, not on a device:
the harness removes what the app's JSContext does not have (`atob`, `btoa`, `setTimeout` and the
shell's own helpers; `TextEncoder`, `URL` and `fetch` are absent anyway). Also fails a package
that uses a host v2 feature (`HOST_FEATURES` in the sdk: `fetchBytes` or `responseType: "bytes"`,
`store`, `now`, `evaluatePage`) newer than its `minAppVersion`, read from every file the bundle
takes in outside `node_modules`.

## The host emulator

`check` and `live` share one emulated host, compiled to pure JavaScript and evaluated inside the
engine (jsc for `check`, a Node vm for `live`), so a host rule is written once and the two cannot
drift. It decides what the app's `ScriptBridge` decides: the manifest's `all` and `api` headers
under the script's own, a script never setting `User-Agent`, `Accept-Encoding` or
`Content-Length`, the error codes (`parse` for a malformed request or argument, `forbiddenHost`,
`timedOut`), `responseType: "bytes"` handing back a `Uint8Array` built in the script's realm, an
in-memory `__host.store` with the app's limits (128 UTF-16 units a key, 65536 UTF-8 bytes a
value, 64 live keys, TTLs), `__host.now()` corrected by the base host's `Date`, and
`__host.web.evaluate`'s checks and single-flight. Only the transport differs: fixtures for
`check`, the network and headless Chromium for `live`.

Both `check` and `live` install a real `__host.html`, so a scraping source is exercised rather
than stubbed. It is one pure-JavaScript bundle compiled into the harness, because `jsc` is a
separate process and cannot call back into Node, and the same bundle is used by `live`, so the
two commands can never disagree about what a selector matches. The app's own bridge is SwiftSoup;
both follow the same CSS dialect, but they are different engines and will not agree on every
exotic selector.

**pack** - rasterises whichever of `icon.svg`, `icon.png`, `icon.jpg` is checked in (prefer
svg > png > jpg) to a 512x512 `icon.png`, then zips the five files with fixed timestamps. The
same content always produces the same bytes; the app treats one package published by two lists
as one package because of this.

**index** - for every `lists/*.json`, reads the packed files and writes
`dist/<target>/index.json` (validated against the sdk's `Index` schema, relative URLs, sha256,
size, the package folder's last commit date) plus `dist/<target>/manifest.json` naming the
package and icon files that target's deploy has to upload.

**site** - for every list that declares a `url`, writes `dist/<target>/site/`: a static page
with an `aletheia://add-list` deep link, the URL, and a QR inlined as SVG at build time, then
a card per source carrying its icon, version, languages and rating. Each source's `icon.png`
and `source.json` are copied in beside the page, so the folder deploys as-is and every card
can link to the manifest that says what that source contacts. Generated from the same data as
the index, so the two cannot disagree. A list marked `"adult": true` gets an age gate that
fails closed without script. The pages are then indexed in the look of an Apache directory
listing: `dist/index.html` for a host serving the tree as-is, and `dist/sources.html`, which an
R2 deploy uploads as `sources` beside each list's `sources/<target>`.

**serve** - runs pack and index, serves `dist/` on the LAN with `cache-control: no-store`, and
reruns both when anything under `packages/` or `lists/` changes. Point the app's developer list
at the printed URL. Every package is served as `<slug>.debug` named `<name> (Dev)`, without
`replaces`, so a dev build installs beside the published one instead of conflicting with it.

**new** - copies the template: an offline source with `hosts: []` that passes `check` as-is,
so the first thing you see from a new package is green.

**live** - builds one package and runs it in Node with a real network behind `__host.fetch`,
honouring the manifest's `hosts` allowlist on every redirect hop, the way the app does. A mirror's
host counts as declared. A POST redirected to another host fails as moved instead of arriving
as a GET without its body; a hop to another host drops `Cookie` and `Authorization`.
`__host.web.evaluate` loads the page in headless Chromium (one browser context per run, the main
frame held to `hosts`, redirects included, `inject` as an async function body at document start
in the page's own world); install it once with
`pnpm exec playwright-core install chromium-headless-shell`. Before the walk it probes `baseURL` and then each mirror, and runs
on the first that neither redirects to another host nor fails to answer. `--mirror` pins one
instead. Calls get the chosen one as `ctx.baseURL`. For comparing a port against what the app
shows today. Never part of `check`.

## Fixtures

`fixtures/smoke.json` is an array of fetch and page fixtures, checked before the run:

```json
[
  { "match": "/ajax/search", "status": 403, "headers": { "x-enc": "0" }, "body": { "code": "key_retired" }, "times": 1 },
  { "match": "/ajax/search", "headers": { "x-enc": "1" }, "bodyBase64": "AAECAw==" },
  { "web": "https://example.com/", "value": { "token": "abc" } }
]
```

A fetch fixture answers the first request whose URL contains `match`, with `status` (200) and
`headers` (none; names are lower-cased as the app reports them), and exactly one of `body` (a
string as-is, which is what a scraping source needs, anything else as JSON) or `bodyBase64`
(raw bytes). A `responseType: "bytes"` request gets `bytes` from either; a text request gets
`text`. `times` answers that many requests and is then skipped, so a retry is smoked by a 403
with `times: 1` before a 200. A page fixture's `value` is what `__host.web.evaluate` resolves
with when `web` appears in the target's `url` (or `baseURL` for an `{ html }` target); `inject`
and `until` do not run under `check`, and a call no page fixture matches rejects `timedOut`.
`__host.store` and `__host.now()` start empty and at the device clock.
`check` takes fixtures in file order, and calls `search("smoke")`, `details("series")`, `chapters("series")`,
`content("series", "chapter")` in that order. Capture real responses from the site and trim
them; the point is that the mapping code runs over real shapes without a network.

MIT.
