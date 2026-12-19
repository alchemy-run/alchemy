# bunny.net Website: vinext

Deploys a [vinext](https://vinext.dev) App Router application to bunny.net with
`Bunny.Website.Vinext`: no container, nothing running between requests.

Alchemy creates a storage zone, a middleware Edge Script and a pull zone:

- vinext's App Router fetch handler runs in the Edge Script, with React bundled in.
- The client build (`dist/client`) goes to the storage zone.
- The pull zone serves `/_next/static/*` and the public files from storage and sends every other path to the script. It keeps what vinext marks cacheable (a static page, an ISR page for its `revalidate` window), and a deploy purges it.

```ts
const site = yield* Bunny.Website.Vinext("Web", {
  env: { GREETING: "Hello from vinext on an Edge Script!" },
});
```

The example includes client hydration, Home/ISR navigation, an
environment-aware `/api/hello?name=Alchemy` route handler, ISR, and public
assets. The data cache is the Edge Script's in-process memory, so each
instance keeps its own. Keep ordinary `vinext()` configuration in Vite;
configure deployment on `Bunny.Website.Vinext`.

The integration package must be installed in the project (it is loaded at
build time):

```sh
bun add -d @alchemy.run/frontend-frameworks
```

## Run locally

```sh
bun run dev
```

`alchemy dev` runs native `vinext dev` with hot reload and creates no
bunny.net resources. Apply `Alchemy.remote()` to deploy live during
development.

## Deploy

Requires the bunny.net account API key: set `BUNNYNET_API_KEY`, or store it once with `alchemy profile` and deploy with `--profile <name>`.

```sh
bun run deploy
```

The site serves at `https://<name>.b-cdn.net` within seconds.

## Test and clean up

```sh
bun test test/dev.test.ts
bun test test/integ.test.ts
bun run destroy
```
