# @alchemy.run/motherduck

MotherDuck for [Alchemy](https://alchemy.run). Declare service accounts, access tokens, databases, shares, Dives, Flights and Guides in the same TypeScript program as the apps that query them.

```sh
npm install alchemy @alchemy.run/motherduck effect
```

A database with migrations, a Dive that charts it, and a service account that reads it through a share:

```typescript
// alchemy.run.ts
import * as MotherDuck from "@alchemy.run/motherduck";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

const content = `import { useSQLQuery } from "@motherduck/react-sql-query";

export const REQUIRED_DATABASES = [
  { type: "database", path: "md:warehouse", alias: "warehouse" },
];

export default function Dive() {
  const { data } = useSQLQuery('SELECT count(*) AS orders FROM "warehouse"."main"."orders"');
  const rows = Array.isArray(data) ? data : [];
  return <h1>{Number(rows[0]?.orders ?? 0)} orders</h1>;
}
`;

export default Alchemy.Stack(
  "Analytics",
  { providers: MotherDuck.providers() },
  Effect.gen(function* () {
    const reader = yield* MotherDuck.ServiceAccount("Reader", {
      username: "warehouse_reader",
    });

    const token = yield* MotherDuck.AccessToken("ReaderToken", {
      serviceAccount: reader.username,
      tokenType: "read_scaling",
    });

    const db = yield* MotherDuck.Database("Warehouse", {
      name: "warehouse",
      migrations: "./migrations",
    });

    const share = yield* MotherDuck.Share("WarehouseShare", {
      database: db.name,
      access: "restricted",
      grants: { users: [reader.username] },
    });

    const dive = yield* MotherDuck.Dive("Orders", {
      title: "Orders",
      content,
    });

    return { tokenName: token.name, shareUrl: share.url, diveUrl: dive.url };
  }),
);
```

Deploy with the access token of an organization Admin (`alchemy profile edit --add MotherDuck`, or `MOTHERDUCK_TOKEN` in CI).

## What a destroy keeps

- **Service accounts are never deleted.** Deleting one deletes its databases and data, so `alchemy destroy` only stops tracking it. Deploy again with `--adopt` to continue with it.
- **Dives, Flights and Guides are kept** unless you opt in with `RemovalPolicy.destroy()`.
- **Access tokens, databases and shares are deleted** with the stack. Keep a database with `RemovalPolicy.retain()`.

## Querying from an app

`MotherDuck.Query` and `MotherDuck.QueryReadWrite` give a Worker, Lambda or any other host a SQL client over HTTPS, signed in with an `AccessToken` you declare.

## Learn more

- [MotherDuck on alchemy.run](https://alchemy.run/motherduck)
- [What is MotherDuck?](https://alchemy.run/motherduck/what-is-motherduck)
- [Setup](https://alchemy.run/motherduck/setup)
- [`examples/motherduck-dives`](https://github.com/alchemy-run/alchemy/tree/main/examples/motherduck-dives)
