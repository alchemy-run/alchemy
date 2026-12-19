# bunny.net Website: Astro

Deploys an [Astro](https://astro.build) site to bunny.net with
`Bunny.Website.Astro`: no adapter setup in the project config, no Docker
and no container.

Alchemy creates a storage zone, a middleware Edge Script and a pull zone.
The pull zone serves the client directory (`/_astro/*`, `public/` files,
prerendered pages) from the storage zone and renders every other path on
demand in the Edge Script, billed per request.

- The home page is server-rendered in the Edge Script and reads `GREETING` from `process.env`.
- `/about/` is prerendered at build time and served from the storage zone.
- A Tailwind-styled Card component ships with the page.

```ts
const site = yield* Bunny.Website.Astro("Astro", {
  env: { GREETING: "Hello from Astro on bunny.net!" },
});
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

`alchemy dev` runs Astro's own dev server (HMR included) and no bunny.net
resources are created.

## Destroy

```sh
bun run destroy
```

## Verify

```sh
bun test test/integ.test.ts   # deploy, fetch through the pull zone, destroy
bun test test/dev.test.ts     # alchemy dev end to end
```
