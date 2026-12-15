# DBOS counter

Two concurrent calls increment the same [Durable Object](https://alchemy.run/dbos).
DBOS runs them one at a time and stores the count in Postgres.

## Run it

Use Node.js 24 and a disposable Postgres database. The database user needs
permission to create the DBOS schema. From this directory, set `DATABASE_URL`
to the database's connection string and run the example twice.

```sh
export DATABASE_URL=postgresql://localhost/dbos_counter
pnpm start
pnpm start
```

Starting with an empty database, the first process prints `2` and the next
prints `4`. Change `"visits"` in [src/index.ts](./src/index.ts) to a new name
to start another counter on the same host.
