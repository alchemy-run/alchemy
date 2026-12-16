# motherduck-dives

A MotherDuck database with a migration, a Dive that charts it, and a service account that reads it through a share.

| Resource | What it is |
| --- | --- |
| `MotherDuck.ServiceAccount` | `alchemy_example_dives_<stage>`, the identity an app signs in as |
| `MotherDuck.AccessToken` | a `read_scaling` token for the service account |
| `MotherDuck.Database` | the warehouse, with `migrations/0001_orders.sql` applied on deploy |
| `MotherDuck.Share` | a restricted share of the database, granted to the service account |
| `MotherDuck.Dive` | "Orders by day", a React component that queries the database |

## Run it

Store the access token of an organization Admin in your profile. Creating a service account needs one.

```sh
alchemy profile edit --add MotherDuck
pnpm run deploy
```

`diveUrl` in the output opens the Dive in MotherDuck.

```sh
pnpm run destroy
```

Destroy drops the database, the share, the token and the Dive. The Dive is deleted because `alchemy.run.ts` opts in with `RemovalPolicy.destroy()`; without it a Dive is kept.

The service account is kept. Alchemy never deletes one, because deleting an account deletes its data. The next deploy continues with it (`adopt(true)`). Delete it yourself under Settings → Service Accounts when you are done.

## Test it

```sh
ALCHEMY_PROFILE=<profile> bun test
```

The test deploys the stack, checks each resource through the MotherDuck API, destroys the stack, and deletes the service account it created.
