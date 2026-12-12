# Auth0 Action

An Auth0 Action, written as an Effect program, that adds the caller's organization to Machine to Machine tokens.

| File | What it declares |
| --- | --- |
| `src/api.ts` | The Reports API (`Auth0.ResourceServer`) with a `read:reports` scope |
| `src/org-claim.ts` | An effectful `Auth0.Action` on `credentials-exchange`, with the `Auth0.GetOrganizationByName` binding |
| `alchemy.run.ts` | The Acme organization, a Machine to Machine application that names it in its metadata, and its grant on the API |

The Action runs for every Machine to Machine token of the tenant, so it returns at once unless the token is for the Reports API. The binding gives the Action its own Machine to Machine application, granted `read:organizations` on the Management API.

Read the [step-by-step tutorial](https://alchemy.run/auth0/tutorial/part-1) built from this example.

## Run

Set up Auth0 credentials ([Setup](https://alchemy.run/auth0/setup)), then from this directory:

```sh
pnpm run deploy
```

The deploy creates two applications in your tenant: the worker and the Action's Management API application.

## Test

`bun test` deploys the stack, requests a token as the worker and checks the `https://example.com/org_id` claim, then destroys the stack.

## Cleanup

```sh
pnpm run destroy
```
