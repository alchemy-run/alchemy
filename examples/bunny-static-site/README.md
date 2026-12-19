# bunny.net: Static site

A plain HTML and TypeScript site deployed with `Bunny.Website.StaticSite`.
Alchemy runs the build command (`vite build` here; any generator works),
creates a storage zone and a pull zone in front of it, then uploads `dist/`
to the storage zone. The pull zone serves the site from bunny.net's CDN and
answers unknown paths with `404.html` and a `404` status. No Edge Script, no
container and no server are involved.

- `alchemy deploy` builds the site and serves it at `https://<name>.b-cdn.net`
  within seconds.
- A redeploy uploads only changed files, deletes the ones that are gone and
  purges them from the pull zone.
- `alchemy dev` runs `dev.command` (Vite's dev server) in place of the build;
  no bunny.net resources are created.

Requires a bunny.net API key (`alchemy login bunny`, or `BUNNYNET_API_KEY`).
An idle site costs nothing beyond bunny.net's monthly minimum; storage and
traffic are billed by use.

```sh
bun run deploy
bun run dev
bun run destroy
```

## Verify

```sh
bun test test/integ.test.ts   # deploy, fetch through the pull zone, destroy
bun test test/dev.test.ts     # alchemy dev end to end
```

Open the deployed URL. Click **count: 0**; it becomes **count: 1**. Click
**Load greeting** and the greeting from `/example.json` appears under the
button.
