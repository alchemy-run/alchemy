# Edge Script with a storage binding

An Effect-form bunny.net Edge Script that stores and serves files in an Edge Storage zone.

- [`Files`](./src/Api.ts): a `Bunny.Storage.StorageZone`.
- [`Api`](./src/Api.ts): a `Bunny.Scripting.EdgeScript` on a `*.bunny.run` hostname. It binds the zone with `Bunny.Storage.ReadWriteZone(zone)`, which puts the zone's password into the script as a secret.

```sh
curl -X PUT "$URL/files/notes/hello.txt" -d "hello"
# 201 {"path":"notes/hello.txt","bytes":5}
curl "$URL/files/notes/hello.txt"
# hello
```

## Deploy

Credentials are the bunny.net account API key: set `BUNNYNET_API_KEY`, or store it once with `alchemy profile` and deploy with `--profile <name>`.

From the repository root:

```sh
pnpm install
cd examples/bunny-edge-script
pnpm deploy
```

## Live test

```sh
bun test test/integ.test.ts
```

The test deploys the stack, uploads a file through the script, reads it back, checks a missing file answers 404, reads the file from the storage zone with the zone's own password, then destroys the stack and checks the script is gone.

## Destroy

```sh
pnpm destroy
```
