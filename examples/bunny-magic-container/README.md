# Magic Containers application

A bunny.net Magic Containers application running a public image behind a CDN endpoint. Everything is in [`alchemy.run.ts`](./alchemy.run.ts):

- `Api`: a `Bunny.Containers.Application` with `image: "traefik/whoami:v1.10"`, one environment variable, and a CDN endpoint named `web` on port 80. `api.url` is its `https://mc-….bunny.run` address.

```sh
curl "$URL/"
# Name: alchemy
# Hostname: …
```

A public image needs no registry. To run your own code, pass `main` (a program Alchemy bundles) or `context` / `dockerfile` (a Dockerfile Alchemy builds) instead of `image`. Both build an image on your machine, so they need `push`: the repository the image is pushed to, which bunny.net then pulls from, and a `Bunny.Containers.Registry` as `registry` when that repository is private.

## Deploy

Credentials are the bunny.net account API key: set `BUNNYNET_API_KEY`, or store it once with `alchemy profile` and deploy with `--profile <name>`.

From the repository root:

```sh
pnpm install
cd examples/bunny-magic-container
pnpm deploy
```

## Live test

```sh
bun test test/integ.test.ts
```

The test deploys the stack, calls the container through its CDN endpoint, checks out of band that the application runs the pinned image, then destroys the stack and checks the application is gone.

## Destroy

```sh
pnpm destroy
```
