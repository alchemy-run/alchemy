# Anthropic agent example

A Claude Managed Agents agent, and a Cloudflare Worker that starts a session of it per request.

- [`src/Agent.ts`](./src/Agent.ts) — the `Anthropic.Agent`, the `Anthropic.Environment` its sessions run in, a `Anthropic.Skill` it loads, and the `Anthropic.MemoryStore` it remembers with.
- [`src/Api.ts`](./src/Api.ts) — a Worker with `Anthropic.CreateSession` and `Anthropic.ReadWriteMemoryStore`: `POST /sessions` starts a session, `GET /sessions/:id` reads the agent's replies, `PUT /notes/:name` writes a note every session reads.
- [`alchemy.run.ts`](./alchemy.run.ts) — deploys both to one stack.

## Commands

```sh
pnpm alchemy profile edit --add Anthropic   # once: the workspace's API key
pnpm --filter anthropic-agent deploy
pnpm --filter anthropic-agent test
pnpm --filter anthropic-agent destroy
```

Each session is billed for the tokens it uses and the time its container runs. The Worker caps a session at $0.25 of list-price usage.
