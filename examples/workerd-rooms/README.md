# workerd rooms

Chat rooms on a self-hosted [workerd](https://workerd.dev) cluster: a Worker
and a Durable Object class, on three workerd nodes of the local Docker
swarm.

- `src/room.ts`: a `Workerd.DurableObject`. Each room is one instance, with
  its messages in the instance's own SQLite database.
- `src/api.ts`: a `Workerd.Worker` that hosts the class and calls a room by
  name.
- `src/cluster.ts`: the pool the Worker runs on, `WorkerdDocker.SwarmPool`.
  Given no bucket, it runs a store of its own on the swarm for the
  cluster's state.

## Run it

Docker must be running, with swarm mode on (`docker swarm init`).

```sh
pnpm alchemy deploy
```

The deploy prints the Worker's URL. Post to a room and read it back:

```sh
curl -X POST "$URL/rooms/lobby?author=sam" -d "hello"
curl "$URL/rooms/lobby"
```

Every request goes to one of the three nodes. One of them runs the room,
and the others forward to it, so the history is the same whichever node
answers.

```sh
pnpm alchemy destroy
```

workerd clusters are experimental upstream: try this, and don't run it in
production yet.
