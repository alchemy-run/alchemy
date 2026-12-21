# Deploy the native Nanocode API on Cloudflare

Use `Split` for clients that speak Nanocode's HTTP and WebSocket protocols.
Use `HarnessLive` and `DurableObjectStorage()` for an Alchemy `AI.Process`
that calls an Effect language model.

`Split` creates two Workers. The runner serves requests, executes the
front and resume WebAssembly modules and streams model responses. The private
Worker hosts SQLite-backed `AgentSession` Durable Objects. Its bundle contains
no WebAssembly. A socket turn or recovery alarm calls the runner through
the `RUNNER` service binding. The runner accesses session state through
the cross-script `SESSIONS` namespace.

## Deploy a single-account agent

```ts
import { Models } from "@alchemy.run/nanocode/Models";
import { Agent } from "@alchemy.run/nanocode/Cloudflare";
import * as Config from "effect/Config";

const assistant = Agent("Agent", {
  token: yield* Config.Redacted("ACCESS_TOKEN"),
  model: Models.claude["claude-haiku-5-5"],
  thinking: "low",
  autoCompactWindowTokens: 200000,
  workspace: true,
  deleteSessions: true,
});
const { runner, objects, sandbox } = yield* assistant;
```

The runner is private by default. Every bearer of the token can operate all
sessions on this deployment. Set `deleteSessions` only if those callers may
also delete sessions. For multiple accounts, replace `token` with
`authority`, a private Worker. Its `POST /authenticate` handler receives
`{ token, method, path }` and returns HTTP 200 with a JSON principal such as
`{ "account": "team-a", "grant": "member-7", "read_only": true }`.
Use `expires_at` for an expiry time in Unix milliseconds. The runner and
session objects send `{ account, grant }` to `POST /active` and require HTTP
204. A read-only principal can read session data but cannot open a socket,
submit work or delete sessions. Authority-backed sockets and event streams
check the grant again before forwarding new events. Keep the authority
available for the lifetime of those connections.

The default route reads the provider key from Effect Config. Set `egress` to
choose another route. If the stack declares a Cloudflare AI Gateway, pass
`gateway: myGateway` directly to `Agent` to bind its ID and account. Use
`egress` for an external gateway or a custom route.

- `{ type: "bedrock", region: "us-east-1" }` uses a Bedrock API key for Claude.
- `{ type: "azure", account, deployment }` sends the Responses API to an
  `Azure.CognitiveServices` deployment with `AZURE_OPENAI_API_KEY`. One
  deployment serves one model, so leave `models` out.
- `{ type: "gateway", id: "my-gateway" }` binds Workers AI and uses the SDK's
  Cloudflare AI Gateway. Supply `token` for an authenticated gateway. For
  `@cf/` models use the `codex` provider and set `accountId` or `CLOUDFLARE_ACCOUNT_ID`.
- `{ type: "service", worker }` forwards native Nanocode egress requests to a
  Worker that implements the SDK's private binding protocol.

With `workspace: true`, a third private Worker runs the SDK shell and file
workspace. Set `workspace.cwd`, `workspace.limits`, `workspace.maxFileBytes`
and `workspace.pythonCpuMs` to configure the shell. The split sandbox accepts
uploads through the file API. The SDK requires a local workspace for mounts
and seeded files. Network access from the sandbox and Code Mode is disabled.

To run Alchemy tools, export a private Worker from its own module.

```ts
import { ToolWorker } from "@alchemy.run/nanocode/Cloudflare/ToolWorker";

export default ToolWorker(
  "IssueTools",
  { main: import.meta.url, tools: [SearchIssues] },
  SearchIssuesLive,
);
```

Import the default export and pass it as `tools` to `Agent`. Provide the
tools' handlers and middleware in the layer. Call `yield* currentToolCall`
in a handler or middleware to read the runner's authority, grant and call ID.
You can nest `AI.ToolGroup` entries in `tools`. Every tool name must be unique.
The tool and the calling process share `AI.ThreadState` for that account and
session. With `workspace: true`, a handler can yield `AI.Sandbox` to execute
commands, read files and write files in the active session workspace. Nanocode
owns the workspace lifetime. Without a workspace, operations fail with
`SandboxError`.

For an external write, store its receipt in a trusted ledger keyed by
account, session and call ID. Supply `recover(call)` in the `ToolWorker`
options to look up that receipt after an interruption. Recovery runs the
tool's middleware without the original input. Never repeat the write in
`recover`. Return one of these results from the Effect.

- `{ status: "confirmed", receipt }` returns the saved result after validation against the tool's success schema.
- `{ status: "running" }` reports that the operation is still in progress.
- `{ status: "unknown" }` reports that the ledger cannot confirm the outcome.

`tools: { worker, definitions }` sends each tool call as JSON to `POST /call`
on the supplied Worker. Return a JSON result and deduplicate writes using
the session and call IDs. Set `tools.recover` to send uncertain calls to
`POST /recover` without the original input. Return the saved JSON result,
HTTP 202 for a running call or HTTP 204 for an unknown outcome.

Bind private MCP Workers with `mcp: { catalog: catalogWorker }`. Each serves
`/mcp` and receives the URI-encoded JSON session authority in
`x-nanocode-authority`. Keep these endpoints private. The runner sets the
header, and a public client could forge it. A `turnEvents` Worker receives
`{ account, session_id, request_id, status, metric }` at `POST /turn` on a best-effort basis.
Deduplicate deliveries by account, session and request ID before calling
`yield* Telemetry.record(metric)` from `@alchemy.run/nanocode/Telemetry`.
The metric contains the turn status and any reported token counts.
It omits prompts, responses and tool arguments.

Use `workspace: { bucket, externalThresholdBytes: 65536 }` to store larger
files in R2 under `nanocode/<encoded account>/`. The bucket retains shared
content after session deletion. Set `workerLoader: true` to isolate JavaScript
cells in dynamic Workers.

For native packages such as PyMuPDF and Pillow, use the
[Daytona v2 example](../../examples/cloudflare-nanocode/daytona/README.md).
Set `workspace: { storage: "r2", bucket, runner }` to share one R2 prefix
between the session file API, Bash in WASM and a private Python command Worker.
The Worker can use `PythonCommand` from
`@alchemy.run/nanocode/Cloudflare/PythonCommand` to acquire a disposable
sandbox per invocation. Both environments have network access disabled by
default. Set `network: true` in the workspace to enable it.

Upload to `POST /sessions/{name}/files?name=plan.pdf` with a known length.
Put the returned path in the prompt. Python can read the original in place.
For Claude, set `workspace.pdf: true` with a `PythonCommand` image containing
`poppler-utils` and a Nanocode SDK supporting `WorkspaceHost.readPdf`.
Claude's `Read` returns the first ten pages of long PDFs as images and
accepts `pages` for later ranges. Short documents up to 3 MiB and ten
pages stay native. Older SDKs ignore this setting.
The R2 route accepts PDFs up to 20 MiB and other files up to 5 MiB. Inline
attachment limits remain model-specific. Session deletion removes that
prefix. Switching the backend does not migrate files from existing sessions.

To run Python in the shell, deploy the SDK's private Python Worker in the same stack.
It loads the matching standard library from its own static assets. Only the sandbox
receives the service binding.

```ts
import { Agent, Python } from "@alchemy.run/nanocode/Cloudflare";

const python = yield* Python("Python");
const assistant = yield* Agent("Assistant", {
  token,
  provider: "claude",
  model: "claude-haiku-5-5",
  workspace: { python, pythonCpuMs: 1000 },
});
```

You can reuse a Worker that exports the SDK's `PythonRunner` entrypoint.
Omit `workspace.python` to leave the Python module and data out of the deployment.

Set `subagents: { durable: true, concurrency: 2, budgets: true }` to enable
native subagents on Claude or Codex. Use `yield* Nanocode.subagents(client).agents`
to list them and `yield* Nanocode.subagents(client).interrupt(id)` to interrupt one.
The runner accepts the default `model` and any additional entries in
`models`. Each entry is a catalog model or an SDK model ID. All entries use
the same backend, wire protocol and credential.

## Declare the Workers

Inside a Cloudflare stack, provide two secrets for a single-account deployment.
The session Worker receives neither secret. Keep the logical ID stable to
retain the session namespace across updates.

```ts
import { Split } from "@alchemy.run/nanocode/Cloudflare";
import * as Config from "effect/Config";

const { runner } = yield* Split("Agent", {
  main: "./src/runner.ts",
  env: {
    ACCESS_TOKEN: yield* Config.Redacted("ACCESS_TOKEN"),
    ANTHROPIC_API_KEY: yield* Config.Redacted("ANTHROPIC_API_KEY"),
  },
});
```

By default both Workers are private. Bind `runner` as a service on another
Worker, or set a custom `domain` or `workersDev: true` on `Split` to expose
the runner. Reserve the `SESSIONS` binding for the session namespace.

## Configure the runner

Put this in `src/runner.ts`. Import `SessionRunner` only from Worker code.
The example allows one bearer token and one model endpoint. A caller with
that token can read and modify all sessions in the account and incur model
charges. For multiple tenants, verify each identity and return a stable
account ID per tenant. Use short-lived grants for socket access.

```ts
import {
  Split,
  Forward,
  Remote,
  type App,
} from "@alchemy.run/nanocode/Cloudflare/SessionRunner";

type Env = App.Env & { ACCESS_TOKEN: string; ANTHROPIC_API_KEY: string };

const runner = Split.create<Env>({
  hands: "attached",
  authenticate: (request, env) =>
    env.ACCESS_TOKEN && Remote.bearerToken(request) === env.ACCESS_TOKEN
      ? "owner"
      : null,
  egress: (env) =>
    Forward.create({
      async fetch(request) {
        const endpoint = "https://api.anthropic.com/v1/messages";
        if (request.method !== "POST" || request.url !== endpoint) {
          return new Response(null, { status: 403 });
        }
        const headers = new Headers(request.headers);
        headers.set("x-api-key", env.ANTHROPIC_API_KEY);
        headers.set("anthropic-version", "2023-06-01");
        return fetch(endpoint, {
          method: "POST",
          headers,
          body: request.body,
          signal: request.signal,
          redirect: "manual",
        });
      },
    }),
  workspace: false,
  subagents: false,
});

export const SessionRunner = runner.SessionRunner;
export default { fetch: runner.fetch.bind(runner) };
```

Use a model enabled for your account. Send `POST /sessions/demo/turns`
with `Authorization: Bearer <ACCESS_TOKEN>`, `Content-Type: application/json`
and `Accept: text/event-stream`. For example, send this body after replacing
the model ID.

```json
{
  "provider": "claude",
  "model": "<MODEL_ID>",
  "claude_orchestration": "direct",
  "request_id": "first",
  "prompt": "Hello"
}
```

Read the saved report with `GET /sessions/demo/turns/first` and the same
authorization header. For a socket turn, connect to `/sessions/demo/socket`
with the subprotocols `["bearer", token]` and add `"type": "turn"` to the body.
The deployment uses Nanocode's attached hands mode. Supply custom tools
through the runner options.

## Use the same native session from an Alchemy process

When using `Agent`, provide `assistant.sessions(Notebook)` on the calling
Worker. It binds the runner and single-account token and uses the agent's
model, reasoning level and deletion policy. For an authority-backed agent,
pass either `{ token: Config.Redacted("CALLER_TOKEN") }` for one caller or
`{ credential }` for multiple callers. The adapter runs the credential Effect
on each operation. Resolve a redacted bearer from the request context and
fail with `AuthorizationError` when it is missing. The [notebook API](../../examples/nanocode/saas/Api.ts)
provides the bearer inside the request handler.

To select an allowed model, declare an `AI.Model` whose name matches the
SDK model ID. Pass the tag to `process.start(key, { model: Fast })` for the
initial choice. A later `session.prompt(text, { model: Other })` changes the
selection for subsequent turns. Selection happens before dispatch. Use
`AgentSessions` below for models with middleware.

The first history or status read on an agent indexes the native log in its
session object. Later reads process new events and fetch at most 500 entries
per page. Pass `page.next` as `after` with the same order to continue. A
custom Split runner still uses the native event log directly.

Use `session.state(MyState)` to share values with tools. The session object
compares and swaps each update atomically. The runner reserves
`/sessions/<name>/alchemy` for this adapter. GET returns the selected model.
POST requires write access for model selection and for all state operations,
including reads. Treat state as caller-controlled data if you expose the
runner to writers. Keep authorization decisions and payment receipts in
a separate trusted store.

### Deploy a declared process

Export `AgentSessions` from its own Worker module. It renders the instructions
from the process layer and registers the mentioned tools and models. The
default model and all mentioned models use the same provider. Give each
model ID one tag so it has one middleware policy.

```ts
import * as AI from "@alchemy.run/ai";
import { Worker } from "@alchemy.run/cloudflare/Workers/Worker";
import { AgentSessions } from "@alchemy.run/nanocode/Cloudflare/AgentSessions";
import * as Layer from "effect/Layer";

export class Notes extends AI.Process<Notes>()("Notes", {}) {}
class Fast extends AI.Model<Fast>()("claude-haiku-5-5") {}
const NotesLive = Notes.toLayer({ description: "Maintain notes" })`
  Use ${AI.CodingTools} to keep notes in the workspace.
`;

export default AgentSessions("NotesAgent", NotesLive, {
  main: import.meta.url,
  provider: "claude",
  model: Fast,
  authority: Worker.ref("Authority"),
}, Layer.empty);
```

Import the default export as `notes` and yield `notes.agent` in the stack.
On the API Worker provide `notes.sessions({ credential })`. Supply tool
handlers and middleware checks in the last argument to `AgentSessions`.
The private Worker compiles the process and serves its tool schemas and
instructions to the runner. Repeated Domain mentions yield one tool. Inline
processes supply instructions through `follow_*`. Provide a process tag's
client layer to start it or send it messages. With token authentication,
`AI.Self` supplies `start_*` and `send_*` for the same process. Authority
grants do not include a bearer for recursive calls, so `AI.Self` requires
token authentication.

Bind each `AI.McpServer` mention by its server name in `mcp`, for example
`mcp: { art: Worker.ref("Art") }`. The native runner discovers and calls
the tools through that private Worker. The local harness uses the server's
Effect client layer.

The full `AI.CodingTools` group uses the native workspace. Mentioning only
`AI.Read` and `AI.Grep` exposes those two handlers and keeps the workspace
private, including when you configure a workspace root. To use an external
sandbox, pass its `AI.Sandboxes` layer as `sandboxes` and omit `workspace`.
A binding such as `GitHub.PushRepository` requires external sandboxes.
Provide the binding and its gateway in the tool Worker's layers. The
binding's public description goes into the instructions. Each command
receives fresh environment variables from the grant. Deleting the session
also removes its external sandbox.

Choose `provider: "effect"` to run a logical model such as `Smart` through
its `AI.Model` layer. Supply that layer for each model in the process.
The private Worker adapts Nanocode's Claude Messages stream to Effect AI
and applies the model's middleware with the session identity. The runner
needs no provider key or gateway in this mode. If the SDK would infer the
OpenAI Responses protocol from a logical name such as `gpt-5`, the runner
uses a `claude-effect-` alias in native requests and logs. Keep the original
name on the Alchemy model.

```ts
export default AgentSessions("ReviewAgent", ReviewLive, {
  main: import.meta.url,
  provider: "effect",
  model: Smart,
  sandboxes: SandboxLive,
  token,
}, SmartLive);
```

For external writes, pass `recover` to `AgentSessions`. Look up the
original receipt using the account, session and call ID. The Worker
checks a confirmed receipt against the tool's success schema.

For a process declared with `as: [Owner]`, call
`yield* process.start(key, { as: Owner.context(owner) })` from trusted API
code. The private start binding stores only the declared request contexts.
A retry with the same identity succeeds. Changing the identity requires
deletion. The bearer still controls access to the account, so authorize
the caller for the session key in the API Worker.

The private tool Worker restores the identity for tool calls and runs model
middleware around each HTTP dispatch. Guarded models require a transport
that exposes each request. A persistent provider socket cannot supply that
check and is refused. Client session sockets still work. See the
[owner and model policy fixture](../integration-tests/test/Nanocode/fixtures/Declared.ts).

### Bind a custom Split runner

For a custom runner, provide `SplitSessions`
on the API Worker. Bind `ACCESS_TOKEN` in that Worker's `env` as a secret.
The API Worker and the session Worker both run without WebAssembly.

```ts
import * as AI from "@alchemy.run/ai";
import { Worker } from "@alchemy.run/cloudflare/Workers/Worker";
import { SplitSessions } from "@alchemy.run/nanocode/Cloudflare/SplitSessions";
import * as Config from "effect/Config";

class Notebook extends AI.Process<Notebook>()("Notebook", {}) {}

export const Sessions = SplitSessions(Notebook, {
  runner: Worker.ref("Agent"),
  provider: "claude",
  model: "claude-sonnet-5-5",
  token: Config.Redacted("ACCESS_TOKEN"),
  turn: { claude_orchestration: "direct" },
});
```

With this layer, `(yield* Notebook).get("demo")` addresses
`/sessions/Notebook%2Fdemo` on the native API. Authorize the key before
granting access. The first turn creates the session. Use `prompt`, `send`,
`history`, `events`, `status`, `steer` and `interrupt`. The custom runner above
uses a fixed model and has no Alchemy state endpoint.
The adapter steers a running turn and starts a turn when idle. A prompt
timeout stops waiting. Retry with the same request ID to retrieve the turn.
Enable `deleteSessions` on both the adapter and the agent to support deletion.

The process cursor counts transcript items. The native stream cursor counts
log events. Keep them separate when reconnecting. Status shows only inputs
already in the native log. The runner has no atomic queue-only cancellation,
so `withdraw` is unavailable. The adapter checks for missed entries once
after connecting and replays the log on reconnect. An idle connection does
not poll the log continuously. The session object keeps native event publication
enabled across watcher changes so a warm runner can deliver the next turn.
A denied stream closes with code `1008`. Restore access before reconnecting.
After authorizing the caller, return `yield* session.serve(request, {
allow: ["send"], origins: ["https://example.com"] })` from the API Worker
to connect `AI.SessionClient`. Omitting `allow` makes the socket read-only.
An open socket keeps its calling Worker active.

## Connect a native client

```ts
import { socket } from "@alchemy.run/nanocode/Client";

const client = socket({
  url, session: "Notebook/demo", token, after: savedNativeCursor,
  reconnect: { attempts: 4, delayMs: 500 },
  onOpen() {
    client.turn({ request_id: "first", prompt: "Hello", provider: "claude", model: "claude-haiku-5-5" });
  },
  onFrame(frame) {
    if (frame.type === "event") saveCursor(client.cursor());
  },
});
```

Use a trusted client with a WebSocket-compatible bearer token. Reconnecting
retains the native cursor and sends no commands automatically. Only a new
persisted sequence resets the retry budget. A policy violation (1008) ends
the connection immediately. Use
`client.cancel(requestId)` to interrupt a turn and `client.close()` to
disconnect. For SDK streaming, attachments, hands and subagent controls,
import `create` from the same module. Supply `url`, `headers()`, `model()`
and a session store with `load()` and `save()` for replay across restarts.

## Split an Alchemy process across Workers

For an existing `AI.Process`, keep its Durable Object class on the Worker
that hosts the process. A separate API Worker can bind directly to those
objects. The host runs Nanocode and stores the session. The API Worker can
serve HTTP and WebSockets without bundling Nanocode or receiving model keys.

1. Export a tag such as `class Notebook extends AI.Process<Notebook>()("Notebook", {}) {}` from a shared module.
2. On the private Worker, provide `AICloudflare.DurableObjectSessions` with
   `Notebook.toLayer(...)`, the harness, model and tools. Set `workersDev: false`.
3. Declare the host and API Workers in the stack. On the API Worker use the
   host's logical ID and the same jurisdiction as the host.

```ts
import { RemoteDurableObjectSessions } from "@alchemy.run/ai/Cloudflare";
import { Worker } from "@alchemy.run/cloudflare/Workers/Worker";
import { Notebook } from "./ProcessTag.ts";

export const Sessions = RemoteDurableObjectSessions(Notebook, Worker.ref("NotebookHost"));
```

Provide this layer to the API handler. Authorize the session key before
calling `notebook.get(key)` or forwarding upgrades to `session.serve(request)`.
The live [split process test](https://github.com/alchemy-run/alchemy/blob/main/packages/integration-tests/test/Nanocode/ProcessSplit.test.ts)
exercises prompt replay and a WebSocket subscription on the same session.
