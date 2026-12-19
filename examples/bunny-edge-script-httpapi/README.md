# Effect HTTP API on an Edge Script

An Effect `HttpApi` served by an Effect-form bunny.net Edge Script, with its jobs stored as files in an Edge Storage zone.

- [`JobApi`](./src/JobApi.ts): the API contract. The script serves it, and the test derives a typed client from the same value.
- [`JobStorage`](./src/JobStorage.ts): where jobs live. `Bunny.Storage.ReadWriteZone(zone)` puts the zone's password into the script as a secret.
- [`Api`](./src/Api.ts): a `Bunny.Scripting.EdgeScript` on a `*.bunny.run` hostname. `HttpRouter.toHttpEffect` turns the API into its `fetch`.

```sh
curl -X POST "$URL/jobs" -H "content-type: application/json" -d '{"content":"render the report"}'
# 201 {"id":"…","content":"render the report","createdAt":"…"}
curl "$URL/jobs/<id>"
curl "$URL/jobs"
curl -X DELETE "$URL/jobs/<id>"
```

## Deploy

Credentials are the bunny.net account API key: set `BUNNYNET_API_KEY`, or store it once with `alchemy profile` and deploy with `--profile <name>`.

From the repository root:

```sh
pnpm install
cd examples/bunny-edge-script-httpapi
pnpm deploy
```

## Live test

```sh
bun test test/integ.test.ts
```

The test deploys the stack, then creates, reads, lists and deletes a job through a typed `HttpApiClient`, reading the job's file from the storage zone with the zone's own password after each write. It checks a bad payload answers 400 and an unknown job 404, then destroys the stack and checks the script is gone.

## Destroy

```sh
pnpm destroy
```
