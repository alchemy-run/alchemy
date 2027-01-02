# Auth0 Organizations

A B2B setup on Auth0: a business customer (Acme) as an organization, the database connection its people sign up with, a member role, and an Action that adds everyone who signs up through that connection to the organization with the role.

| File | What it declares |
| --- | --- |
| `src/acme.ts` | The web app, the `AcmeUsers` database connection it offers, the `AcmeMember` role, and the `Acme` organization with the connection enabled |
| `src/join-acme.ts` | An effectful `Auth0.Action` on `post-user-registration`, with the `Auth0.AddOrganizationMembers` and `Auth0.AssignOrganizationMemberRoles` bindings |
| `alchemy.run.ts` | The Stack |

The Action runs for every sign-up on the tenant, so it returns at once for other connections. Its bindings give it its own Machine to Machine application, granted `create:organization_members` and `create:organization_member_roles` on the Management API.

## Run

Set up Auth0 credentials ([Setup](https://alchemy.run/auth0/setup)), then from this directory:

```sh
pnpm run deploy
```

## Test

`bun test` deploys the stack, signs a user up through the web app's sign-up endpoint, waits for the Action to add them to Acme with the member role, deletes the user, then destroys the stack.

## Cleanup

```sh
pnpm run destroy
```

Deleting the connection deletes the users who signed up through it.
