# Async Edge Script

An async-form bunny.net Edge Script: an ordinary handler file, typed with `Bunny.Scripting.InferEnv`. It does the same job as [`bunny-edge-script`](../bunny-edge-script): store and serve files in an Edge Storage zone.

- [`Files`](./alchemy.run.ts): a `Bunny.Storage.StorageZone`.
- [`Api`](./alchemy.run.ts): a `Bunny.Scripting.EdgeScript` whose `main` is [`src/api.ts`](./src/api.ts). Its `env` holds a literal and the zone's hostname, name and password. Plain values become edge script variables and the `Redacted` password a secret.
- `ApiEnv` is `Bunny.Scripting.InferEnv<typeof Api>`: the handler's second argument.

```sh
curl "$URL/"
# hello: PUT or GET /files/<name>
curl -X PUT "$URL/files/notes/hello.txt" -d "hello"
# stored
curl "$URL/files/notes/hello.txt"
# hello
```

## Deploy

Credentials are the bunny.net account API key: set `BUNNYNET_API_KEY`, or store it once with `alchemy profile` and deploy with `--profile <name>`.

From the repository root:

```sh
pnpm install
cd examples/bunny-edge-script-async
pnpm deploy
```

## Live test

```sh
bun test test/integ.test.ts
```

The test deploys the stack, checks the handler read `GREETING`, checks out of band that the script has three variables and one secret, uploads a file through the script and reads it back, reads it from the storage zone with the zone's own password, then destroys the stack and checks the script is gone.

## Destroy

```sh
pnpm destroy
```
