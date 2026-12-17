# @alchemy.run/nanocode

Run [Nanocode 1.0](https://nanocode.xyz/) in an Alchemy process. The npm package includes
the [pinned SDK and WebAssembly runtime](https://github.com/nanocodexyz/nanocode-ts/releases/tag/build-a4c8bfd)
and its licenses. Consumers install the SDK from the package itself.

```sh
pnpm add @alchemy.run/nanocode @alchemy.run/ai alchemy effect
```

```ts
import { HarnessLive } from "@alchemy.run/nanocode";
import { SqliteStorage } from "@alchemy.run/nanocode/Bun";
import * as Layer from "effect/Layer";

export const Live = HarnessLive.pipe(Layer.provide(SqliteStorage("./agents.sqlite")));
```

Provide this layer alongside your process's default model and tools. Use
`@alchemy.run/nanocode/Node` for Node SQLite or `DurableObjectStorage()` from
`@alchemy.run/nanocode/Cloudflare` inside a Cloudflare Durable Object.
Use a single writer per database. The Node adapter needs `node:sqlite`.
Use Node 22.13+ or enable `--experimental-sqlite` on Node 22.5 through 22.12.

See the [guide](https://alchemy.run/ai/nanocode) for model dispatch, session
recovery and native SDK access through `open`, or deploy the
[Workers AI example](https://github.com/alchemy-run/alchemy/tree/main/examples/cloudflare-nanocode).

For a native HTTP and WebSocket API, [deploy the split Workers](https://github.com/alchemy-run/alchemy/blob/main/packages/nanocode/SPLIT.md).
The runner executes WebAssembly and owns model credentials. A private Worker stores
the sessions in SQLite Durable Objects. Use `SplitSessions` from
`@alchemy.run/nanocode/Cloudflare/SplitSessions` for an `AI.Process` client
that shares prompts and history with the native API. It queues steers as new turns. Only the runner loads
WebAssembly.

For a separate API Worker that uses the same Alchemy sessions, bind
`AICloudflare.RemoteDurableObjectSessions(Process, Worker.ref("Host"))`.
The private host keeps the full process API, model credentials and WebAssembly.
For direct tools on one backend, import both `DurableObjectStorage` and
`claude` or `codex` from `@alchemy.run/nanocode/Cloudflare/Storage` and pass
the module to the factory. The Worker then bundles only the selected module.

Nanocode runs `AI.CodeMode` groups in native cells. The harness denies cell
HTTP requests by default. Supply `harness({ fetch })` to enforce your own
outbound request policy. Use `image(block)` to send
an MCP image to the model. Provide `CodingTools` with `AI.Sandboxes` to let
Nanocode use its own workspace tools. `open` returns the SDK's AgentRuntime
and releases it when the Effect scope closes.

Use `mcpHttp` for Effect MCP servers that deduplicate writes by session and call ID.
Use `harness({ recover, onMetric, pricing })` to look up receipts and track
usage. The guide covers the metadata format and Code Mode image attachments.

## Measure a local session

From `packages/integration-tests` in the repository, run
`bun test/Nanocode/benchmark.ts 1000`. It drives a single SQLite session with a
deterministic model and checks the final history page before and after reopening.
It reports the last turn's time to first streamed text, reply time, WASM memory,
page timings and statement counts. Set the turn count to 100 or 10000 to vary
the workload. Add `--history` to drive one turn and populate the rest of the
history index with synthetic rows. That mode measures pagination only.
