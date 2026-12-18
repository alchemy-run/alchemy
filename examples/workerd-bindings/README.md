# workerd bindings

One Worker on a self-hosted [workerd](https://workerd.dev) cluster that uses
every storage and messaging binding: an R2 bucket, a D1 database, a KV
namespace, a queue it both sends to and consumes, and a cron.

- `src/resources.ts`: the bucket, the database, the namespace and the queue.
- `src/api.ts`: the `Workerd.Worker` that binds them all.
- `src/cluster.ts`: the pool, three workerd nodes on the local Docker swarm.

## Run it

Docker must be running, with swarm mode on (`docker swarm init`).

```sh
pnpm alchemy deploy
```

```sh
curl -X PUT "$URL/files/hello.txt" -d "hello"   # R2 + D1, and a queued job
curl "$URL/files/hello.txt"                      # from R2
curl "$URL/files"                                # from D1
curl "$URL/jobs/hello.txt"                       # {"state":"done"} once consumed
curl "$URL/swept"                                # when the cron last ran
```

```sh
pnpm alchemy destroy
```

workerd clusters are experimental upstream: try this, and don't run it in
production yet.
