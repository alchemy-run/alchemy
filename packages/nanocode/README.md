# @alchemy.run/nanocode

Run [Nanocode 1.0](https://nanocode.xyz/) in an Alchemy process. The npm package includes
the [pinned SDK and WebAssembly runtime](https://github.com/Plana-Solutions/nanocode-ts/releases/tag/build-6c7052a)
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

For a standalone session, provide the same `HarnessLive` and storage layers
along with the model and tool layers. Register the harness during initialization,
then call the session from a request handler.

```ts
import * as Nanocode from "@alchemy.run/nanocode";

const harness = yield* Nanocode.Harness({ models: [Fast], tools: [SearchIssues] });
const session = harness.session("issue-42", { instructions: "Find related issues." });
const reply = yield* session.prompt("Find duplicate reports", { requestId: "delivery-1" });
```

A session keeps its model, tools and instructions across restarts. Use a new
name or delete the session to change them. Give each harness in the same
host a distinct `name`. For tools or models that need a session identity,
open the session with `{ as: Owner.context(userId) }`. Later calls can omit
`as` to reuse the saved identity. Authorize the session key before opening it.
Use `session.state(MyThreadState)` to read or update the state shared with tools.
Opening or deleting one session leaves other session names free to proceed.

Pass image or PDF bytes to a model that accepts them, or reference a file already in the session workspace.

```ts
const answer = yield* session.prompt("Compare the screenshot with the report.", {
  requestId: "delivery-2",
  attachments: [
    { mediaType: "image/png", data: screenshotBytes },
    { mediaType: "application/pdf", data: invoiceBytes, fileName: "invoice.pdf" },
    { name: "report", path: "/workspace/report", type: "text/plain", size: 120 },
  ],
});
const checkpoint = yield* session.snapshot;
```

Both `send` and `prompt` persist the bytes with the queued message. The model
gets images and PDFs whole, up to 20 MiB a message. On Claude one PDF can be
10 MiB. A larger PDF, or any PDF on Codex, is written to the turn's own
directory under `uploads/` in the session workspace and referenced in the prompt;
a session without a workspace refuses it. The read tools of Claude, Pi and
Antigravity open PDFs. Nanocode does not send Codex files yet, so give a Codex
model a tool or shell command that reads them. The SDK formats file
references as prompt text. A reference does not upload data or grant file
access. The SDK returns `{ snapshot: true }` when it writes a checkpoint and
`{ snapshot: false }` when no checkpoint is due. If it returns
`{ busy: true }`, wait until the turn finishes before trying again.

Call `yield* session.open()` before using controls on a new session.
For a native model, call `yield* session.settings({ thinking: "low" })` before
the first turn. The session persists the selection across restarts. On an idle
session that can retain its connection, use `yield* session.preconnect` to warm the model. Use
`yield* session.sideQuestion("What did we decide?")` to ask about the conversation
without adding a turn. `yield* session.compact` returns `{ compacted: true }` or
`{ busy: true }`.

`Nanocode.subagents(session)` controls an opened session's child agents under
the session's lock. It works the same on a standalone session and on a
`SplitSessions` session. Page the directory with `agentsPage({ after, limit })`,
then message, ask, budget, interrupt or close a child by its ID. Only the
Cloudflare runner keeps child event history, so `events` fails on a local runtime.

When handling `AI.HarnessError`, inspect its `cause` for `AuthorizationError`,
`ModelUnavailable`, `StorageError` or `RecoveryError` where applicable.
The [GitHub issue bot](https://github.com/alchemy-run/alchemy/tree/main/examples/cloudflare-nanocode-github)
uses this API in a Durable Object. For native model layers, pass an entry such
as `Nanocode.Models.claude["claude-sonnet-5-5"]` to `Nanocode.configuredModel`
as the second argument.

See the [guide](https://alchemy.run/ai/nanocode) for model dispatch, session
recovery and native SDK access through `open`, or deploy the
[Workers AI example](https://github.com/alchemy-run/alchemy/tree/main/examples/cloudflare-nanocode).

For a native HTTP and WebSocket API, [deploy the split Workers](https://github.com/alchemy-run/alchemy/blob/main/packages/nanocode/SPLIT.md).
The runner executes WebAssembly and owns model credentials. A private Worker stores
the sessions in SQLite Durable Objects. Use `SplitSessions` from
`@alchemy.run/nanocode/Cloudflare/SplitSessions` for an `AI.Process` client
that shares prompts, history and live events with the native API. It can steer or
interrupt the current turn. Use `Agent` from `@alchemy.run/nanocode/Cloudflare`
to deploy the runner with a model, bearer token and optional private sandbox.
Its `runtime` prop passes `hedge`, `isolateMemoryBudgetBytes`, `retainedTurns`
and `cellYieldMs` to the SDK's `Split.create` unchanged. The runner keeps each
MCP Worker's tool listing per account in its Durable Objects, so a server must
list the same tools for every session of an account.
Use `@alchemy.run/nanocode/Client` for the native SDK transport.
It also re-exports the SDK's browser utilities unchanged: `Config` for chat state,
`TabLeader` for tab coordination, `Capabilities` for browser hand tools, `Subagents`
for the subagent tree, `Retry`, and the rendering helpers.
Use [`Nanocode.Api`](https://github.com/alchemy-run/alchemy/blob/main/examples/nanocode/remote.ts) for the Distilled Effect
client. It covers session and turn operations, cancellation, event streams,
files, blobs, hands, side questions and subagent management. Provide a credentials layer per caller.
The [deployment examples](https://github.com/alchemy-run/alchemy/tree/main/examples/nanocode) cover a multi-account API,
an E2B coding sandbox and a PostgreSQL-backed Effect Cluster.

To call an `Agent` from another Worker, bind its runner with `ReadSessions` or
`ReadWriteSessions` from `@alchemy.run/nanocode/Cloudflare`. The client has
the Distilled operations, inputs and typed errors. `ReadSessions` exposes only
the requests a read-only token may send.

```ts
import { ReadWriteSessions } from "@alchemy.run/nanocode/Cloudflare";

const sessions = yield* ReadWriteSessions(
  Cloudflare.Worker.ref("Assistant"),
  yield* Config.Redacted("ASSISTANT_TOKEN"),
);
const report = yield* sessions.getTurn({ session: "demo", request_id: "first" });
```

Provide `ReadWriteSessionsBinding` to reach the runner over a service binding,
or `ReadWriteSessionsHttp` to call its public URL from any host. To act as
whoever calls your Worker, pass `{ credential }`: an Effect the client runs on
every call to read the caller's token, failing with `AuthorizationError`. Reads
are resent while the runner is busy, after its `retry-after`. Writes are never
resent. `attachHand` opens a hand's WebSocket with the token `createHandToken`
returned and gives you the runner's raw upgrade response. It needs
`ReadWriteSessionsBinding`. From another host, pass that token and the runner's
public URL to the SDK's `Hand.connect`.

For a separate API Worker that uses the same Alchemy sessions, bind
`AICloudflare.RemoteDurableObjectSessions(Process, Worker.ref("Host"))`.
The private host keeps the full process API, model credentials and WebAssembly.
For direct tools on one backend, import both `DurableObjectStorage` and
`claude` or `codex` from `@alchemy.run/nanocode/Cloudflare/Storage` and pass
the module to the factory. The Worker then bundles only the selected module.

Nanocode runs `AI.CodeMode` groups in native cells. Code Mode applies to the
entire session, so mixing direct and Code Mode tools fails at setup. The harness denies cell
HTTP requests by default. Supply `harness({ fetch })` to enforce your own
outbound request policy. Use `image(block)` to send
an MCP image to the model. `open` returns the SDK's AgentRuntime and releases
it when the Effect scope closes.

Provide `Nanocode.CodingTools` with `AI.Sandboxes`. In `HarnessLive`, a process
that mentions `AI.Grep` and `AI.Read` gets just those sandbox handlers, even
when the model sets a workspace root. The handlers run in the sandbox's
working directory and need the corresponding shell utilities. Mention the
full `AI.CodingTools` group to use the backend's native workspace tools.
Split [`AgentSessions`](https://github.com/alchemy-run/alchemy/blob/main/packages/nanocode/SPLIT.md#deploy-a-declared-process) also supports
individual sandbox tools and Effect model layers.

Use `mcpHttp` for Effect MCP servers that deduplicate writes by session and call ID.
Use `harness({ recover, onMetric, pricing })` to look up receipts and track
usage. The guide covers the metadata format and Code Mode image attachments.

## Native models and telemetry

A native model's `egress` says where its requests go, the same option the
Cloudflare `Agent` takes. With `nativeModel`, each route below needs its
`apiKey`. `configuredModel` reads a key the route leaves out from Effect
Config. To [call Bedrock or Azure without a key](https://alchemy.run/ai/nanocode#call-bedrock-or-azure-without-a-key),
use `bedrockModel` or `azureModel`:

- `{ type: "direct" }`, the default, calls the provider's own API with
  `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` or `GEMINI_API_KEY`, according to the
  wire protocol.
- `{ type: "bedrock", region }` sends Claude Messages to Amazon Bedrock with
  `AWS_BEARER_TOKEN_BEDROCK`. Set `max_tokens` to override the Bedrock default
  of 8192.
- `{ type: "azure", account, deployment }` sends the Responses API to an Azure
  OpenAI deployment with `AZURE_OPENAI_API_KEY`. Pass
  `{ customSubDomainName }` and `{ deploymentName }`. An `Agent` and
  `azureModel` also take the `Azure.CognitiveServices` account and deployment.

Enable `harness({ telemetry: true })` to trace each drive attempt and record
Effect counters and histograms for turns, recovery, model usage and tools.
Import the metrics from `@alchemy.run/nanocode/Telemetry`. Replayed calls do
not increase token counts.

## PostgreSQL

Install the optional peer with `pnpm add postgres@^4.1.1`. On Node.js,
provide `PostgresStorage` to the low-level `open` API.

```ts
import { open } from "@alchemy.run/nanocode";
import { PostgresStorage } from "@alchemy.run/nanocode/Postgres";
import * as Effect from "effect/Effect";

const read = Effect.gen(function* () {
  const agent = yield* open(config, { dispatch });
  return yield* Effect.promise(() => agent.page(config.scope, 0, 100));
}).pipe(Effect.scoped, Effect.provide(PostgresStorage(url, { schema: "agents" })));
```

Within the scope of `open`, use `Nanocode.controls(agent)` for typed Effects
over submissions, drive steps, hands, snapshots, branch transfer, settings,
`sideQuestion(text)`, `compact` and `setThinking(level)`. The SDK's minimum
write set [rejects queued edits](https://github.com/nanocodexyz/nanocode-ts/blob/6c7052afcde6b83c63ca5120838db9a599571964/src/wasm/logs.rs#L151-L161)
with a `HarnessError` on SQLite, Durable Objects and PostgreSQL. The original
message stays queued. The pinned SDK can publish branch lineage with zero
inherited turns even after a successful snapshot. Managed sessions therefore
do not offer a conversation fork.

Persist the same session UUID and scope across restarts. The SDK writes gates
while driving a turn. Save pending inputs separately if they must survive a
crash before the first gate commits. The adapter fences stale writers and
retains old gates. It does not prune stored history.

For durable prompts, provide the same storage layer to `HarnessLive`.

```ts
const Live = Nanocode.HarnessLive.pipe(
  Layer.provide(PostgresStorage(url, { schema: "assistant" })),
);
```

Use a dedicated schema for each independent harness. Opening a new harness
on the same schema takes ownership. PostgreSQL rejects further writes from
the previous instance, including checkpoints and session deletion. Raw
`open` sessions retain their own per-session fencing.

On Effect Cluster, provide `EntityStorage` from
`@alchemy.run/nanocode/EffectCluster` to the harness in `AICluster.EntitySessions`.
On Cloudflare it uses the entity's Durable Object SQLite storage. On Node.js
it uses the cluster's PostgreSQL client. Install the `postgres` peer for the
SDK's SQL translator. Grant the database role permission to create tables
in the current schema. Entities share tables for history, queued messages,
tool calls and gates. Each entity has its own writer. When a runner takes
over, the old runner loses write access to that entity. A persisted alarm
resumes an interrupted turn even if no client reconnects.

Node.js runners load the SDK's WebAssembly file from disk, which their bundle
can't carry: install the pinned `nanocode-ts` in the runner image with the
`dockerfile` option, which `SwarmPool` (Docker) and `ServicePool` (Railway) take. The
[cluster example](https://github.com/alchemy-run/alchemy/blob/main/examples/nanocode/cluster/Sessions.ts)
does this. The other pools that run on Node.js have no such option, so they
can't run Nanocode. A `DurableObjectPool` needs nothing.

## Measure a local session

From `packages/integration-tests` in the repository, run
`bun test/Nanocode/benchmark.ts 1000`. It drives a single SQLite session with a
deterministic model and checks the final history page before and after reopening.
It reports the last turn's time to first streamed text, reply time, WASM memory,
page timings and statement counts. Set the turn count to 100 or 10000 to vary
the workload. Add `--history` to drive one turn and populate the rest of the
history index with synthetic rows. That mode measures pagination only.
