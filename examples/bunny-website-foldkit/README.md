# bunny.net Website: Foldkit

Deploys a [Foldkit](https://foldkit.dev) app to bunny.net with
`Bunny.Website.Foldkit`: no Edge Script, no Docker and no container.

Alchemy creates a storage zone and a pull zone, then uploads the Vite
build. The pull zone serves the app from bunny.net's CDN, lets browsers
keep the hashed files under `assets/` for a year, and answers client-side
routes with the app shell. With `output: "server"` and `ssr.build` in
`vite.config.ts`, pages render in a middleware Edge Script instead.

- The app is browser-only: Foldkit mounts it into the shell.
- A Tailwind-styled Card view ships with the page.

```ts
const site = yield* Bunny.Website.Foldkit("Foldkit", {});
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
