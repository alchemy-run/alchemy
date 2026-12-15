# Effect workflows on DBOS

An order waits for approval across two Node.js processes. Its [workflow](./src/workflows.ts)
records the approver in a Durable Object, sleeps for two seconds, and returns
the order confirmation. DBOS stores the workflow journal and receipt in Postgres.

## Run it

Use Node.js 24 and a disposable Postgres database. The database user needs
permission to create the DBOS schema. From this directory, set `DATABASE_URL`
to the database's connection string.

```sh
export DATABASE_URL=postgresql://localhost/dbos_orders
pnpm start
APPROVED_BY=sam pnpm start
pnpm start
```

The first process prints the execution ID and `Running`, then exits. The
second sends the approval to the same run and prints `Order o-1 approved by sam`.
The third prints the original execution ID and the `Completed` result.
Set `ORDER_ID` to a new value to start another run.

See [Effect workflows on DBOS](https://alchemy.run/dbos/compute/effect-workflows).
