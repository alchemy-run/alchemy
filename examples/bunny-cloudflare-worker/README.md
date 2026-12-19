# bunny.net bindings on a Cloudflare Worker

A Cloudflare Worker that publishes files to bunny.net: bunny.net bindings work on a host bunny.net does not run.

- [`Files`](./src/Api.ts): a `Bunny.Storage.StorageZone`.
- [`Cdn`](./src/Api.ts): a `Bunny.CDN.PullZone` that serves the zone on `<name>.b-cdn.net`.
- [`Api`](./src/Api.ts): a `Cloudflare.Worker`. `Bunny.Storage.WriteZone(zone)` binds the zone's password and `Bunny.CDN.PurgeUrl(cdn)` an API key that may purge this one pull zone; both reach the Worker as secrets.

```sh
curl -X PUT "$URL/files/notes/hello.txt" -d "hello"
# 201 {"url":"https://….b-cdn.net/notes/hello.txt"}
curl "https://….b-cdn.net/notes/hello.txt"
# hello
```

## Deploy

Credentials are the bunny.net account API key: set `BUNNYNET_API_KEY`, or store it once with `alchemy profile` and deploy with `--profile <name>`. The Worker also needs Cloudflare credentials from the same profile.

From the repository root:

```sh
pnpm install
cd examples/bunny-cloudflare-worker
pnpm deploy --profile <name>
```

## Live test

```sh
ALCHEMY_PROFILE=<name> bun test test/integ.test.ts
```

The test deploys the stack, publishes a file through the Worker and fetches it from the CDN hostname, publishes a second version and checks the CDN serves it after the purge, reads the file from the storage zone with the zone's own password, then destroys the stack and checks the pull zone is gone.

## Destroy

```sh
pnpm destroy --profile <name>
```
