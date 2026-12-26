# Auth0 protected API

A Cloudflare Worker that serves an API and accepts only access tokens Auth0 issued for it.

| File | What it declares |
| --- | --- |
| `src/api.ts` | The Orders API (`Auth0.ResourceServer`) with `read:orders` and `write:orders` scopes |
| `src/worker.ts` | The Worker: `Auth0.VerifyAccessToken(OrdersApi)` checks each request's bearer token, then the handler checks the `read:orders` scope |
| `alchemy.run.ts` | The API, a Machine to Machine application (`Reporting`) granted `read:orders` on it, and the Worker |

`Auth0.VerifyAccessToken` checks the token's signature against the tenant's public keys, its issuer, its audience and its expiry. It calls only the tenant's public endpoints, so the Worker gets no Auth0 application and no secret, only `AUTH0_DOMAIN`. A refused token answers `401` with the check that refused it (`missing`, `signature`, `audience`, `expired`, …); a token without the scope answers `403`.

## Run

Set up Auth0 credentials ([Auth0 setup](https://alchemy.run/auth0/setup)) and Cloudflare credentials ([Cloudflare setup](https://alchemy.run/cloudflare/setup)), then from this directory:

```sh
pnpm run deploy
```

The deploy creates one application in your Auth0 tenant (`Reporting`) and one Worker.

## Test

`bun test` deploys the stack, requests a client-credentials token as `Reporting`, and calls `GET /orders` with it (`200` and the claims the Worker read), without a token (`401`) and with a tampered token (`401`, `signature`). Then it destroys the stack.

## Cleanup

```sh
pnpm run destroy
```
