# bunny.net Website: Nuxt

Deploys a [Nuxt](https://nuxt.com) site to bunny.net with
`Bunny.Website.Nuxt`: no adapter setup in the project config, no Docker
and no container.

Alchemy creates a storage zone, a middleware Edge Script and a pull zone.
The pull zone serves the client directory (`/_nuxt/*`, `public/` files)
from the storage zone and renders every other path on demand in the Edge
Script, billed per request.

- The home page is server-rendered in the Edge Script and reads `GREETING` from the script's environment.
- `/about` is prerendered at build time and served from the storage zone.
- `/api/hello` is a server route that runs in the Edge Script.
- A Tailwind-styled Card component ships with the page.

```ts
const site = yield* Bunny.Website.Nuxt("NuxtSite", {
  env: { GREETING: "Hello from Nuxt on bunny.net!" },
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

`alchemy dev` runs Nuxt's own dev server (HMR included) and no bunny.net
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
