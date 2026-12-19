# bunny.net Website: React Router

Deploys a [React Router](https://reactrouter.com) v7 framework-mode app to
bunny.net with `Bunny.Website.ReactRouter`: no Docker and no container.

Alchemy creates a storage zone, a middleware Edge Script and a pull zone.
The pull zone serves the client directory (`/assets/*`, `public/` files)
from the storage zone and runs every other path (loaders, actions, the
server render) in the Edge Script, billed per request.

- The home page's loader runs in the Edge Script and reads `GREETING` from `process.env`.
- A Tailwind-styled Card component ships with the page.

```ts
const site = yield* Bunny.Website.ReactRouter("Web", {
  env: { GREETING: "Hello from React Router on bunny.net!" },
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
