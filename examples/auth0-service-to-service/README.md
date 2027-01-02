# Auth0 service to service

One Cloudflare Worker calls another with a Machine to Machine token, and the callee checks it.

| File | What it declares |
| --- | --- |
| `src/api.ts` | The Quotes API (`Auth0.ResourceServer`) with a `read:quotes` scope |
| `src/quotes.ts` | The Quotes Worker: `Auth0.VerifyAccessToken(QuotesApi)` checks each request's bearer token, then the handler checks `read:quotes` |
| `src/gateway.ts` | The Gateway Worker: `Auth0.GetAccessToken(QuotesApi, { scopes: ["read:quotes"] })` gets a token, and `Cloudflare.Workers.Fetch(Quotes)` calls Quotes over a service binding |
| `alchemy.run.ts` | The API and both Workers |

`Auth0.GetAccessToken` gives the Gateway its own Machine to Machine application and a client grant from it to the Quotes API. Its credentials are bound into the Gateway (`AUTH0_CLIENT_SECRET` as a secret). The Gateway requests a token on its first call and reuses it until shortly before it expires. Quotes gets no application, only `AUTH0_DOMAIN`.

The service binding keeps the call off the public internet, but Quotes still authorizes the caller by its token: it is reachable at its own URL too, and refuses a request without one.

## Run

Set up Auth0 credentials ([Auth0 setup](https://alchemy.run/auth0/setup)) and Cloudflare credentials ([Cloudflare setup](https://alchemy.run/cloudflare/setup)), then from this directory:

```sh
pnpm run deploy
```

The deploy creates one application in your Auth0 tenant (the Gateway's) and two Workers.

## Test

`bun test` deploys the stack, calls the Gateway's `GET /quote` and checks Quotes' answer (`200`, the Gateway application's `<client id>@clients` as the caller, `read:quotes` as the scope), and calls Quotes directly without a token (`401`). Then it destroys the stack.

## Cleanup

```sh
pnpm run destroy
```
