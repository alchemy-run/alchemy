# bunny.net Website: Vocs

Deploys a [Vocs](https://vocs.dev) documentation site to bunny.net with
`Bunny.Website.Vocs`: no Edge Script, no Docker and no container.

Alchemy creates a storage zone and a pull zone, builds the site with
`renderStrategy: "full-static"` (set in `vocs.config.ts`, so every page is
prerendered) and uploads it. The pull zone serves pages, `public/` files,
`llms.txt` and the hashed assets from bunny.net's CDN and answers unknown
paths with Vocs' 404 page. Vocs' own server is not used: bundled into one
file it is 26 MB minified, above the 10 MB a bunny.net Edge Script may be.

- `/`, `/guide` and `/counter` are prerendered and served from the storage zone.
- The counter on `/counter` hydrates in the browser.

```ts
// vocs.config.ts: defineConfig({ renderStrategy: "full-static", ... })
const site = yield* Bunny.Website.Vocs("VocsDocs", {});
```

The integration package must be installed in the project (it is loaded
dynamically at deploy time):

```sh
bun add -d @alchemy.run/frontend-frameworks
```

## Deploy

Requires a bunny.net API key (`alchemy login bunny`, or `BUNNYNET_API_KEY`).

```sh
bun run deploy
```

The site serves at `https://<name>.b-cdn.net` within seconds. Unchanged
sources skip the build on later deploys (the input files are
content-hashed, scoped by `memo.include`), and a redeploy uploads only
changed files and purges them from the pull zone.

## Dev

```sh
bun run dev
```

`alchemy dev` runs the framework's own dev server (HMR included) and no
bunny.net resources are created.

## Destroy

```sh
bun run destroy
```

## Verify

```sh
bun test test/integ.test.ts   # deploy, fetch through the pull zone, destroy
bun test test/dev.test.ts     # alchemy dev end to end
```
