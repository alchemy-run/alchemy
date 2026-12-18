# Anthropic messages example

A Cloudflare Worker that calls the Claude API directly: one request, one response, with no agent or session around it.

- [`src/Api.ts`](./src/Api.ts) — a Worker with `Anthropic.CreateMessage`, `CountMessageTokens`, `CreateMessageBatch`, `ReadWriteFiles` and `ReadModels`. It classifies a support ticket, counts a prompt's tokens before sending it, classifies tickets in a batch at half price, and summarizes an uploaded file.
- [`alchemy.run.ts`](./alchemy.run.ts) — deploys the Worker. The stack's API key is bound into it as a secret.

## Commands

```sh
pnpm alchemy profile edit --add Anthropic   # once: the workspace's API key
pnpm --filter anthropic-messages deploy
pnpm --filter anthropic-messages test
pnpm --filter anthropic-messages destroy
```
