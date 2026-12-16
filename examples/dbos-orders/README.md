# DBOS orders

This stack owns an orders queue and a daily report schedule. The worker registers
the handlers. A separate producer queues an order, sends approval and reads the
workflow's progress from Postgres.

Use Node 24 and an empty, disposable Postgres database. The deploy user needs
permission to create the DBOS schema. Run the following in this directory.

```sh
export DBOS_APPLICATION_NAME=store
export DBOS_SYSTEM_DATABASE_URL=postgresql://localhost/dbos_orders
export DBOS_APPLICATION_VERSION=v1
pnpm exec alchemy deploy --stage dev --yes
pnpm worker
```

In a second shell, set the same application name and URL and run the producer.

```sh
export DBOS_APPLICATION_NAME=store
export DBOS_SYSTEM_DATABASE_URL=postgresql://localhost/dbos_orders
pnpm order
ORDER_ID=order-2 pnpm order
```

Each order prints `Waiting for approval`, `Approved` and `Result Approved`.
Reusing an ID reads the same execution. The worker logs the decision once on
a normal run. A crash before the step finishes can repeat the log.

Stop producers and let pending work finish. Stop the worker with Ctrl-C and
remove the queue and schedule with `pnpm exec alchemy destroy --stage dev --yes`.
The database, schema and workflow history remain.
