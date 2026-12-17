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

For a process that uses the runner's models and tools, provide `SplitSessions`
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
granting access. The first turn creates the session. Use `prompt`, `send` and `history`
with a fixed model. A lease can outlive the active turn, so `steer` queues
a new turn like `send`. A prompt timeout stops waiting for
the reply. Retry with the same request ID to retrieve the turn.

For sockets, use the native endpoint. The adapter returns 501 from `serve`
and fails unsupported operations such as `events`, `state`, `status`, `withdraw`,
`interrupt` and `delete`. For the complete Alchemy process API, use the
private process host below. The two deployments have separate stores.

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
