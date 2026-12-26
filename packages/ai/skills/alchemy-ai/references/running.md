# Running processes

## Choose a harness

One Layer, with its storage and its coding tools. Nothing else changes between them.

```typescript
const HarnessLive = Layer.mergeAll(Pi.HarnessLive, Pi.CodingTools).pipe(
  Layer.provide(PiCloudflare.DurableObjectStorage),
);
```

```typescript
const HarnessLive = Layer.mergeAll(OpenCode.HarnessLive, OpenCode.CodingTools).pipe(
  Layer.provide(OpenCodeCloudflare.DurableObjectStorage),
);
```

```typescript
import * as Nanocode from "@alchemy.run/nanocode";
import { DurableObjectStorage } from "@alchemy.run/nanocode/Cloudflare";

const HarnessLive = Layer.mergeAll(Nanocode.HarnessLive, Nanocode.CodingTools).pipe(
  Layer.provide(DurableObjectStorage()),
);
```

More: [Run processes on Pi](https://alchemy.run/ai/harnesses#run-processes-on-pi), [Run them on OpenCode instead](https://alchemy.run/ai/harnesses#run-them-on-opencode-instead), [Nanocode](https://alchemy.run/ai/nanocode).

## Run on Claude Managed Agents (AWS)

Claude's own loop, run by Amazon Bedrock and signed for with the host's IAM role: no key. Claude's coding tools run in a container of the tool runner; your tools, MCP servers and code mode run in the host. Models must come from `AIAWS.Model`, and the host must run as a role (a Lambda Function, an ECS Task).

```typescript
const Tools = AWS.Bedrock.ToolRunner("MyTools", { packages: ["git"] });

const HarnessLive = Layer.mergeAll(AIAWS.ManagedAgentsCodingTools, AI.DefaultModel(Smart)).pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      AIAWS.ManagedAgentsHarness({ tools: Tools }),
      AIAWS.Model(Smart, { model: "us.anthropic.claude-sonnet-5-5" }),
    ),
  ),
);
```

Add `AIAWS.TableStorage(table)` wherever the host can restart.

More: [Run the process on it](https://alchemy.run/aws/bedrock/managed-agents#run-the-process-on-it), [Keep sessions across restarts](https://alchemy.run/aws/bedrock/managed-agents#keep-sessions-across-restarts).

## Run on an AgentCore Harness or Claude Code (AWS)

`AIAWS.AgentCoreHarness({ agent: harness })` runs every process on one declared `AWS.BedrockAgentCore.Harness`, AWS's own loop in a microVM for each session. Provide `AIAWS.AgentCoreCodingTools` for `AI.Bash`, `AI.Read`, `AI.Edit` and `AI.Write`.

`ClaudeCode.Harness()` runs the Claude Code CLI in each session's sandbox, from any `AI.Sandboxes` Layer whose image has it installed. On AWS the sandbox's role calls Claude on Bedrock, so no key is in the sandbox:

```typescript
const Base = AWS.Bedrock.ToolRunner("MyBase", {
  packages: ["nodejs", "npm", "git"],
  setup: ["npm install -g @anthropic-ai/claude-code"],
  policyStatements: [/* bedrock:InvokeModel on the models */],
});

const HarnessLive = Layer.mergeAll(ClaudeCode.Harness(), ClaudeCode.CodingTools, AI.DefaultModel(Smart)).pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      // every Sandboxes Layer takes an AI.Workspaces; this one mounts session storage on Base
      AIAWS.AgentCoreSandboxes(Base).pipe(Layer.provide(AIAWS.AgentCoreWorkspaces())),
      AIAWS.Model(Smart, { model: "us.anthropic.claude-sonnet-5-5" }),
    ),
  ),
);
```

On both, your tools, MCP servers and code mode run in the host: no credential of yours enters the microVM or the sandbox.

More: [AgentCore Harness](https://alchemy.run/aws/bedrock/agentcore-harness#run-the-process-on-it), [Run Claude Code in each session](https://alchemy.run/aws/bedrock/agentcore-runtime#run-claude-code-in-each-session), [Your tools run in the microVM](https://alchemy.run/aws/bedrock/agentcore-runtime#your-tools-run-in-the-microvm).

## Host the model, then the process

Host the model as any model is. Then give `AICloudflare.DurableObjectSessions` the prose of each process, provided with what a session runs on and the models it mentions. It gives back the same process, with one Durable Object for each session, named after its key. Do not write the object.

```typescript
// src/Worker.ts
const Harness = Layer.mergeAll(HarnessLive, AI.DefaultModel(Smart), PostAnswerLive).pipe(
  Layer.provide(Layer.mergeAll(SmartLlama, SandboxLive)),
  Layer.provide(Boat.CreateSandboxHttp),
);

// Its policy holds Triage, so it still needs one.
const BoardLive = Board.layer(IssueWorkLive).pipe(
  Layer.provide(DomainCloudflare.layerDurableObjects()),
);

const TriageSessions = AICloudflare.DurableObjectSessions(
  TriageLive.pipe(Layer.provide(Layer.mergeAll(Harness, BoardLive))),
);

const Live = BoardLive.pipe(Layer.provideMerge(TriageSessions));
```

Provide `Live` to the Worker. The model needs the process and the process needs the model: the host closes that loop, so no thunk and no second build of the model is needed. The prose's Layer is built again inside each session's object, so the harness and its storage belong to that one session.

More: [Cloudflare](https://alchemy.run/ai/cloudflare#host-the-process), [One object for each session](https://alchemy.run/ai/hosting#one-object-for-each-session).

## Host it on Rivet

The process's Layer does not change. `AIRivet.DurableObjectSessions` (`@alchemy.run/ai/Rivet`) takes the class that holds the sessions, this file and the pool. Export it as default: the pool's nodes load it, and a caller imports it and provides it.

```typescript
// src/Sessions.ts
export default AIRivet.DurableObjectSessions(
  "Sessions",
  { main: import.meta.url, pool: Default },
  TriageLive.pipe(Layer.provide(Harness)),
);
```

With a model, both share one host, written once below them:

```typescript
// src/Live.ts
const BoardLive = Board.layer(IssueWorkLive).pipe(Layer.provide(DomainRivet.layerDurableObjects()));

const TriageSessions = AI.ObjectSessions(
  TriageLive.pipe(Layer.provide(Layer.mergeAll(Harness, BoardLive))),
);

export default BoardLive.pipe(
  Layer.provideMerge(TriageSessions),
  Layer.provide(Rivet.layerObjectHost("App", { main: import.meta.url, pool: Default })),
);
```

Pi, OpenCode and Nanocode have no storage Layer for a Rivet actor: provide a harness of your own.

More: [Rivet](https://alchemy.run/ai/rivet).

## Host it on Effect Cluster

The same two files with `AICluster.EntitySessions` (`@alchemy.run/ai/EffectCluster`), and with a model, `DomainCluster.layerEntities()` on `Cluster.layerObjectHost`.

```typescript
// src/Sessions.ts
export default AICluster.EntitySessions(
  "Sessions",
  { main: import.meta.url, pool: Default },
  TriageLive.pipe(Layer.provide(Harness)),
);
```

Each session is an entity id on whichever runner holds its shard. On Pi, provide `PiCluster.EntityStorage` (`@alchemy.run/pi/EffectCluster`) to the harness: conversations live in Pi's tables in the cluster's Postgres (the Durable Object's SQLite on a `DurableObjectPool`) and follow its shard. On Nanocode, provide `EntityStorage` (`@alchemy.run/nanocode/EffectCluster`), which keeps them in the same places. OpenCode has no storage Layer for an entity: provide a harness of your own.

More: [Effect Cluster](https://alchemy.run/ai/effect-cluster).

## Reach a session

Anything given the hosted process holds the client: a policy, a saga, a Worker. Each call goes to the session's object.

```typescript
const triage = yield* Triage;

yield* triage.get(issueId).send(`The issue is ${issueId}.`, { requestId: "start" });
const reply = yield* triage.get(issueId).prompt("What did you find?");
```

More: [Reach a session](https://alchemy.run/ai/hosting#reach-a-session).

## Run it in memory

`Domain.InMemory` hosts the model in one process and `AI.MemorySessions` hosts the process beside it. `AI.scripted` plays a process in place of a model: it stores each message, runs your function as the turn, and stores its answer.

```typescript
const TriagePlayed = AI.scripted(
  Triage,
  Effect.gen(function* () {
    const issues = yield* Issue;
    return Effect.fn(function* ({ key }: AI.Turn) {
      yield* issues.send(new LabelIssue({ issueId: IssueId.make(key), label: "bug" }));
      return "Labeled bug.";
    }, Effect.orDie);
  }),
);

const BoardInMemory = Board.layer(IssueWorkLive).pipe(Layer.provide(Domain.InMemory));

const TriageInMemory = AI.MemorySessions(TriagePlayed.pipe(Layer.provide(BoardInMemory)));

const Live = BoardInMemory.pipe(Layer.provideMerge(TriageInMemory));
```

More: [In memory](https://alchemy.run/ai/in-memory).

## Without a host

A process's Layer runs its sessions wherever it is built: yield the process in a Durable Object you write, and its sessions live in that object's storage. `get` is then a local lookup, and the session's live `events()` can be read there. Use it only when a session belongs to something that is already an object of yours.

More: [Without a host](https://alchemy.run/ai/hosting#without-a-host).

## Give tools a sandbox

```typescript
// src/Sandbox.ts
import * as AI from "@alchemy.run/ai";
import * as AIBoat from "@alchemy.run/ai/Boat";
import * as Boat from "@alchemy.run/boat";
import * as Layer from "effect/Layer";

export const SandboxLive = AIBoat.Sandboxes(
  Boat.Snapshot("Checkout", { run: ["git clone https://github.com/acme/widgets ~/repo"] }),
).pipe(Layer.provide(AI.EphemeralWorkspaces));
```

E2B, Daytona, Modal, Archil and AWS (AgentCore Runtime sessions) have the same Layer under `@alchemy.run/ai/<Platform>`. On Cloudflare Containers it is `AICloudflare.Sandboxes(Base).pipe(Layer.provide(AICloudflare.SnapshotWorkspaces()))`, given a `Cloudflare.Container` a Durable Object schedules, and it needs no key. Only tools that use `AI.Sandbox`, and the coding tools, need one.

To keep a sandbox's files past the sandbox, provide the platform's storage Layer instead of `AI.EphemeralWorkspaces`: `AIDaytona.VolumeWorkspaces(volume)`, `AIModal.VolumeWorkspaces(volume)`, `AIE2B.VolumeWorkspaces(volume)`.

More: [Say where sandboxes run](https://alchemy.run/ai/sandboxes#say-where-sandboxes-run), [Choose where files live](https://alchemy.run/ai/workspaces#choose-where-files-live).

## Sessions survive eviction

The harness arms the object's alarm while a session has work. An evicted object wakes up and the session carries on. Mark a tool `replay: "safe"` if its call may run again after a crash. If it charges or sends something, pass the service an idempotency key made from `AI.ToolCall`'s `conversationId` and `callId`, which a call that runs again keeps.

More: [A session survives its object](https://alchemy.run/ai/hosting#a-session-survives-its-object), [Say whether a call may run twice](https://alchemy.run/ai/tools#say-whether-a-call-may-run-twice), [Charge or send only once](https://alchemy.run/ai/tools#charge-or-send-only-once).

## See what a session did

```typescript
const session = triage.get(String(issue));

const { status, queued } = yield* session.status;
const page = yield* session.history({ after, take: 50 });
```

Each item is a message, the tools an answer called, or a tool's result. Both work from outside a hosted session's object; ask again with the `seq` of the last item to read only what is new. A hosted session's live `events()` stays in its object.

More: [Read the transcript](https://alchemy.run/ai/processes#read-the-transcript), [Watch a session](https://alchemy.run/ai/processes#watch-a-session).

## Connect a front end

A page reads sessions through the Domain model, never from a session. See [front-end.md](front-end.md).

More: [Connect a front end](https://alchemy.run/ai/front-end).
