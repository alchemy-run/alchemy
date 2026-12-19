# bunny.net Website: Next.js

Deploys a [Next.js](https://nextjs.org) site to bunny.net with
`Bunny.Website.Nextjs`: no adapter setup in the project config, no OpenNext.

Alchemy creates a storage zone, a Magic Containers application, a pull zone
with one edge rule, and a small middleware Edge Script:

- `/_next/static/*` and the `public/` files are uploaded to the storage zone, the pull zone's origin. They never reach the server.
- Every other path is rendered by `next` in the container: the edge rule makes the application the origin of those paths.
- The edge keeps what Next marks cacheable (`app/about/page.jsx` is prerendered), and a deploy purges it.

Next.js is the one framework that runs in a container on bunny.net: its
server loads its pages and `node_modules` from disk at run time, so it
cannot be a single Edge Script.

```ts
const site = yield* Bunny.Website.Nextjs("Nextjs", {
  push: { repository: "ghcr.io/<you>/web" },
  env: { GREETING: "Hello from Next.js on bunny.net!" },
});
```

- `app/page.jsx` is server-rendered on every request and reads `GREETING` from `process.env`.
- `app/api/hello/route.ts` is an App Router API route; `app/api/host/route.ts` shows the host the site was called on.

## The image

Alchemy builds the server's image with your local Docker and pushes it to
`push.repository`, where bunny.net pulls it from. bunny.net's own registry
does not accept an account API key, so the repository is one of yours.

This example pushes to [ttl.sh](https://ttl.sh), an anonymous registry
that keeps an image for a day, so it runs without a registry account. For
a site you keep, use a repository of your own: a public one on Docker Hub
or GitHub Container Registry needs only `push`; a private one also needs a
`Bunny.Containers.Registry` passed as `registry`.

The integration package must be installed in the project (it is loaded
dynamically at deploy time):

```sh
bun add -d @alchemy.run/frontend-frameworks
```

## Deploy

Requires Docker, and the bunny.net account API key: set `BUNNYNET_API_KEY`,
or store it once with `alchemy profile` and deploy with `--profile <name>`.

```sh
bun run deploy
```

The first deploy takes about a minute. A change to the app is a rolling
update of the container (50 to 100 seconds). Unchanged sources skip the
build and the rollout: the input files are content-hashed (scoped by
`memo.include`). The container bills while it runs.

## Dev

```sh
bun run dev
```

`alchemy dev` runs `next dev` (HMR included); no image is built and no
bunny.net resources are created.

## Test and clean up

```sh
bun test test/dev.test.ts
bun test test/integ.test.ts
bun run destroy
```
