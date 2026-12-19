# Stream library with an Edge Script

A bunny.net Stream video library and a collection, listed by an Effect-form Edge Script.

- [`Videos`](./src/Api.ts): a `Bunny.Stream.VideoLibrary`.
- [`Featured`](./src/Api.ts): a `Bunny.Stream.Collection` in that library.
- [`Api`](./src/Api.ts): a `Bunny.Scripting.EdgeScript`. `Bunny.Stream.ReadLibrary(library)` binds the library's read-only key into the script as a secret.

```sh
curl "$URL/collections"
# [{"guid":"…","name":"…"}]
curl "$URL/videos?collection=<guid>"
# [{"guid":"…","title":"Launch trailer"}]
```

Upload videos with the library's own key (the `apiKey` output), in the dashboard or through the Stream API.

## Deploy

Credentials are the bunny.net account API key: set `BUNNYNET_API_KEY`, or store it once with `alchemy profile` and deploy with `--profile <name>`.

From the repository root:

```sh
pnpm install
cd examples/bunny-stream
pnpm deploy
```

## Live test

```sh
bun test test/integ.test.ts
```

The test deploys the stack, checks the script lists the collection, creates a video in the collection with the library's key, checks the script lists it, then destroys the stack and checks the library is gone.

## Destroy

```sh
pnpm destroy
```
