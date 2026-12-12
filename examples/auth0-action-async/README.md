# Auth0 Action (async handler)

An Auth0 Action written as a plain async handler, with no Effect, that adds the caller's plan to Machine to Machine tokens.

| File | What it declares |
| --- | --- |
| `alchemy.run.ts` | The Reports API, a Machine to Machine application with `tier: "pro"` in its metadata, its grant, and the `TierClaim` Action |
| `src/tier-claim.ts` | The handler, `onExecuteCredentialsExchange`, reading its secrets from `event.secrets` |

Every `env` entry of the Action becomes an Action secret, and `Auth0.InferEnv` types `event.secrets` from them. The Action runs for every Machine to Machine token of the tenant, so it returns at once unless the token is for the Reports API.

For the same Action written as an Effect program, with a Management API binding, see [auth0-action](../auth0-action).

## Run

Set up Auth0 credentials ([Setup](https://alchemy.run/auth0/setup)), then from this directory:

```sh
pnpm run deploy
```

## Test

`bun test` deploys the stack, requests a token as the worker and checks the `https://example.com/tier` claim, then destroys the stack.

## Cleanup

```sh
pnpm run destroy
```
