# bunny.net Website: Vite

A Tailwind React SPA deployed with `Bunny.Website.Vite`. Alchemy creates a
storage zone and a pull zone in front of it, then uploads the `vite build`
output to the storage zone. The pull zone serves the site from bunny.net's
CDN, lets browsers keep the hashed files under `assets/` for a year, and
answers client-side routes with the app shell. No Edge Script, no container
and no server are involved.

- `alchemy deploy` builds the SPA and serves it at `https://<name>.b-cdn.net`
  within seconds.
- A redeploy uploads only changed files and purges them from the pull zone.
- `alchemy dev` is Vite's own server (HMR included); no bunny.net resources
  are created.

Requires a bunny.net API key (`alchemy login bunny`, or `BUNNYNET_API_KEY`).

```sh
bun run deploy
bun run destroy
```

## Verify

```sh
bun test test/integ.test.ts   # deploy, fetch through the pull zone, destroy
bun test test/dev.test.ts     # alchemy dev end to end
```
