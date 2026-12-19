# bunny.net Website: Effect UI

Deploys an [Effect UI](https://ui.effect.website) app to bunny.net with
`Bunny.Website.EffectUI`: no Docker and no container.

`HtmlServerVite.plugin` in `vite.config.ts` prerenders the pages listed in
`src/prerender.ts` and, with `serverOutDir`, emits a server handler for
every other path. Alchemy creates a storage zone, a middleware Edge Script
and a pull zone: the pull zone serves the prerendered pages and the hashed
assets from the storage zone and renders the rest in the Edge Script,
billed per request.

- `/` and `/about` are prerendered and served from the storage zone.
- `/counter/42?count=3` renders on request in the Edge Script and shows the query's count.
- An unknown path gets the app's own not-found page with a 404.

```ts
const site = yield* Bunny.Website.EffectUI("Web", {
  output: "server",
});
```

Omit `output` for a browser-only app, or set `output: "static"` to deploy
only prerendered pages; neither creates an Edge Script.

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
sources skip the build on later deploys, and a redeploy uploads only
changed files and purges them from the pull zone.

## Dev

```sh
bun run dev
```

`alchemy dev` runs the project's own Vite dev server, which
`HtmlServerVite` renders pages in, and no bunny.net resources are created.

## Destroy

```sh
bun run destroy
```

## Verify

```sh
bun test test/integ.test.ts   # deploy, fetch through the pull zone, destroy
bun test test/dev.test.ts     # alchemy dev end to end
```
