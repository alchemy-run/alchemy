# Effect workflows on DBOS

An order waits for approval across two Node.js processes. Its [workflow](./src/workflows.ts)
logs the approval, sleeps for two seconds and returns the order confirmation.
The workflow only imports Effect and Alchemy. Choose the DBOS engine in
[the entry point](./src/index.ts).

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
Set `ORDER_ID` to a new value to start another run. Use the same executor ID
when restarting this example so DBOS recovers the pending execution.

The default engine uses native DBOS steps. Run the same workflow with one
Durable Object per execution by setting `ENGINE` in both processes.

```sh
ENGINE=durable-object ORDER_ID=o-2 pnpm start
ENGINE=durable-object ORDER_ID=o-2 APPROVED_BY=sam pnpm start
```

See [Effect workflows on DBOS](https://alchemy.run/dbos/compute/effect-workflows).
