# daytona-sandboxes

A Cloudflare Worker that runs code in [Daytona](https://daytona.io) sandboxes created at request time, from an image built at deploy:

- `POST /run` runs a command in a fresh sandbox and deletes it.
- `PUT /users/:user/files/:path` writes a file in the user's own sandbox, `dev-{user}`. It stops after 15 idle minutes and starts again, with the user's changes, on the next request.
- `DELETE /users/:user` deletes the user's sandbox.

The routes have no authentication: anyone who can reach the Worker can run commands and use any user's sandbox. Put it behind your own auth before deploying it anywhere public.

```sh
alchemy profile edit --add Daytona
bun run deploy
```

See [`@alchemy.run/daytona`](../../packages/daytona/README.md) for the docs.
