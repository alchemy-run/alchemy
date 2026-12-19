# DNS zone with records

A bunny.net DNS zone with three records. Everything is in [`alchemy.run.ts`](./alchemy.run.ts):

- `Zone`: a `Bunny.DNS.Zone`. The example makes up a domain from the stage, which bunny.net accepts without delegation. Replace it with a domain you own and point the domain at `zone.nameservers` at your registrar.
- `Www`: an `A` record for `www`.
- `Spf`: a `TXT` record at the apex.
- `Cdn`: a `Bunny.CDN.PullZone`, and `CdnAlias`: a `PullZone` record that makes `cdn.<domain>` answer with that pull zone's edge servers.

## Deploy

Credentials are the bunny.net account API key: set `BUNNYNET_API_KEY`, or store it once with `alchemy profile` and deploy with `--profile <name>`.

From the repository root:

```sh
pnpm install
cd examples/bunny-dns
pnpm deploy
```

## Live test

```sh
bun test test/integ.test.ts
```

The test deploys the stack, checks out of band that the zone holds the three records, asks one of the zone's nameservers for each of them, then destroys the stack and checks the zone is gone.

## Destroy

```sh
pnpm destroy
```
