# Storage zone behind a CDN

Static files in a bunny.net Edge Storage zone, served by a pull zone on `<name>.b-cdn.net`. Everything is in [`alchemy.run.ts`](./alchemy.run.ts):

- `Files`: a `Bunny.Storage.StorageZone`, the origin.
- `Cdn`: a `Bunny.CDN.PullZone` with the storage zone as its origin.
- `TextCache`: a `Bunny.CDN.EdgeRule` that sets `Cache-Control: public, max-age=3600` on `.txt` files.
- `Assets`: a `Bunny.Website.AssetDeployment` that uploads [`./public`](./public) on each deploy, deletes files that are no longer there, and purges the changed URLs from the pull zone.

Edit a file in `public/` and deploy again: only that file is uploaded and purged.

## Deploy

Credentials are the bunny.net account API key: set `BUNNYNET_API_KEY`, or store it once with `alchemy profile` and deploy with `--profile <name>`.

From the repository root:

```sh
pnpm install
cd examples/bunny-cdn-storage
pnpm deploy
```

## Live test

```sh
bun test test/integ.test.ts
```

The test deploys the stack, fetches both files through the `*.b-cdn.net` hostname, checks the edge rule's header is on the `.txt` file only, checks out of band that the pull zone's origin is the storage zone and that it carries the rule, then destroys the stack and checks the pull zone is gone.

## Destroy

```sh
pnpm destroy
```
