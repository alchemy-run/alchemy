# Effect RPC on an Edge Script

Effect RPC procedures served by an Effect-form bunny.net Edge Script, with their jobs stored as files in an Edge Storage zone.

- [`JobRpcs`](./src/JobRpcs.ts): the procedures. The script serves them, and the test derives a typed client from the same value.
- [`Api`](./src/Api.ts): a `Bunny.Scripting.EdgeScript` on a `*.bunny.run` hostname. `RpcServer.toHttpEffect` turns the group into its `fetch`, and `Bunny.Storage.ReadWriteZone(zone)` puts the zone's password into the script as a secret.

The script speaks JSON over HTTP `POST`. Call it with `RpcClient.make(JobRpcs)` over `RpcClient.layerProtocolHttp({ url })` and `RpcSerialization.layerJson`, as [the test](./test/integ.test.ts) does.

## Deploy

Credentials are the bunny.net account API key: set `BUNNYNET_API_KEY`, or store it once with `alchemy profile` and deploy with `--profile <name>`.

From the repository root:

```sh
pnpm install
cd examples/bunny-edge-script-rpc
pnpm deploy
```

## Live test

```sh
bun test test/integ.test.ts
```

The test deploys the stack, then creates, reads and deletes a job through the typed client, reading the job's file from the storage zone with the zone's own password after each write. It checks a deleted job fails with a typed `JobNotFound`, then destroys the stack and checks the script is gone.

## Destroy

```sh
pnpm destroy
```
