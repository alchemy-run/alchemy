# cloudflare-surrealdb

A Cloudflare Worker that reads and writes notes in SurrealDB. Alchemy creates the SurrealDB Earth cluster, the database with its migrations, and the user the Worker signs in as.

```sh
surreal cloud auth login
alchemy profile edit --add Surrealdb --method cli
alchemy deploy
```

```sh
curl -X POST "$URL" -H 'content-type: application/json' -d '{"body":"hello"}'
```

- `src/Db.ts` declares the cluster, the database and the user.
- `src/Api.ts` is the Worker.
- `migrations/` holds the SurrealQL files a deploy runs once each.
