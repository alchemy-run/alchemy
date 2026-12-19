# One Edge Script calling another

Two Effect-form bunny.net Edge Scripts: a public gateway that calls a backend only it may use.

| Script    | Access                  | Routes              |
| --------- | ----------------------- | ------------------- |
| `Gateway` | public                  | `GET /quote?n=`     |
| `Quotes`  | callers with the secret | `GET /quote?n=`     |

- [`Quotes`](./src/Quotes.ts) answers a request that carries the secret in `x-quotes-token`, and `401` to any other.
- [`Gateway`](./src/Gateway.ts) yields `Quotes` in its Construction, which deploys it after `Quotes` and stores the `Quotes` URL on the gateway as a variable. It forwards `GET /quote` with the secret.
- [`QuotesToken`](./src/resources.ts) is an `Alchemy.Random`: generated once, kept in state, and stored on both scripts as a secret.

bunny.net signs nothing between two Edge Scripts: a script has no identity, and every `*.bunny.run` hostname is public. A random secret both scripts hold is therefore the only way for `Quotes` to tell the gateway from anyone else.

## Deploy

Credentials are the bunny.net account API key: set `BUNNYNET_API_KEY`, or store it once with `alchemy profile` and deploy with `--profile <name>`.

From the repository root:

```sh
pnpm install
cd examples/bunny-service-to-service
pnpm deploy
```

The stack outputs `url` (the gateway) and `quotesUrl`:

```sh
curl "$url/quote?n=1"     # 200, served by Quotes through the gateway
curl "$quotesUrl/quote"   # 401, no secret
```

## Live test

```sh
bun test test/integ.test.ts
```

The test deploys the stack and checks the gateway answers `200` with a body from `Quotes`, and that a direct call to `Quotes` answers `401` without the secret and with a wrong one. It then destroys the stack and checks both scripts are gone.

## Destroy

```sh
pnpm destroy
```
