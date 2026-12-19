# Bunny Database from an Edge Script

A Bunny Database (libSQL) with migrations, read and written from an Effect-form Edge Script.

- [`Db`](./src/Api.ts): a `Bunny.Database.Database` with `migrations: "./migrations"`. Pending `.sql` files in [`migrations/`](./migrations) are applied on each deploy.
- [`Api`](./src/Api.ts): a `Bunny.Scripting.EdgeScript`. `Bunny.Database.Connect(database)` mints a token for the script and binds it as a secret; the handler passes the URL and token to `@libsql/client`, which the script bundle resolves to its web build.

```sh
curl -X POST "$URL/notes" -d "remember the milk"
# 201 {"id":1,"body":"remember the milk"}
curl "$URL/notes"
# [{"id":1,"body":"remember the milk"}]
```

## Deploy

Credentials are the bunny.net account API key: set `BUNNYNET_API_KEY`, or store it once with `alchemy profile` and deploy with `--profile <name>`.

From the repository root:

```sh
pnpm install
cd examples/bunny-database
pnpm deploy
```

## Live test

```sh
bun test test/integ.test.ts
```

The test deploys the stack, checks out of band that the migration ran, writes a note through the script, reads it back, reads the row from the database with a short-lived token, then destroys the stack and checks the database is gone.

## Destroy

```sh
pnpm destroy
```
