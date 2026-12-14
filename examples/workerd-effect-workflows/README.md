# Effect workflows on workerd

A durable order workflow on a self-hosted [workerd](https://workerd.dev)
cluster. The workflow is written with `effect/workflow` and
`alchemy/Workflows`, and runs on `Workerd.Workflows.layerDurableObjectEngine`:
every run is one Durable Object, with its journal in the object's SQLite
database.

- `src/workflows.ts`: the `Order` workflow. It waits for an approval,
  writes a receipt to an R2 bucket, sleeps, and ships.
- `src/api.ts`: a `Workerd.Worker` that starts, approves and reads runs.
- `src/cluster.ts`: the pool, three workerd nodes on the local Docker swarm.

## Run it

Docker must be running, with swarm mode on (`docker swarm init`).

```sh
pnpm alchemy deploy
```

Start an order, approve it, and read it until it has shipped:

```sh
curl -X POST "$URL/orders/o-1?amount=42"
# {"executionId":"..."}
curl -X POST "$URL/orders/o-1/approve?executionId=$ID&by=sam"
curl "$URL/orders/o-1?executionId=$ID"
```

The run waits for the approval without using compute, and its ten-second
sleep is the object's alarm. Stop a node meanwhile (`docker service update
--force`): the run's object moves to another node and carries on.

```sh
pnpm alchemy destroy
```

workerd clusters are experimental upstream: try this, and don't run it in
production yet.
