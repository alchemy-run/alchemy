# @alchemy.run/surrealdb

SurrealDB for [Alchemy](https://alchemy.run). Declare SurrealDB Earth clusters, databases with their migrations, and users in the same TypeScript program as the apps that query them.

```sh
npm install alchemy @alchemy.run/surrealdb effect
```

A cluster, a database with migrations, and the user an app signs in as:

```typescript
// alchemy.run.ts
import * as Surrealdb from "@alchemy.run/surrealdb";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "MyApp",
  {
    providers: Surrealdb.providers(),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const cluster = yield* Surrealdb.Cluster("Cluster");
    const db = yield* Surrealdb.Database("Db", {
      cluster,
      namespace: "app",
      migrations: "./migrations",
    });
    const user = yield* Surrealdb.User("App", { database: db, roles: ["EDITOR"] });
    return { endpoint: user.endpoint, username: user.name };
  }),
);
```

Sign in once, then deploy:

```sh
surreal cloud auth login
alchemy profile edit --add Surrealdb --method cli
alchemy deploy
```

Creating, changing and deleting a cluster needs a SurrealDB login. SurrealDB documents its personal access tokens as read-only for clusters. See [Credentials and CI](https://alchemy.run/surrealdb/credentials).

## Learn more

- [SurrealDB on alchemy.run](https://alchemy.run/surrealdb)
- [Setup](https://alchemy.run/surrealdb/setup)
- [Databases and migrations](https://alchemy.run/surrealdb/databases)
- [Users and connections](https://alchemy.run/surrealdb/users)
