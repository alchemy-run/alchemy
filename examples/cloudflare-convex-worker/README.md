# cloudflare-convex-worker

A Cloudflare Worker that reads and writes a Convex deployment. The functions are written with [Confect](https://confect.dev), and the Worker calls them with `ConfectClient`.

```sh
bun alchemy deploy
```

`POST /` adds a message and `GET /` lists them. Follow the [Convex tutorial](https://alchemy.run/convex/tutorial/part-1) to build it step by step.
