# Tools and models

## A tool

The class and its Layer, in `<Name>.tool.ts`.

```typescript
// src/PostAnswer.tool.ts
import * as AI from "@alchemy.run/ai";
import * as GitHub from "@alchemy.run/github";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Repo } from "./Repo.ts";

export class PostAnswer extends AI.Tool<PostAnswer>()("post_answer", {
  description: "Post your answer on the issue as a comment, in Markdown.",
  parameters: Schema.Struct({ issue: Schema.Number, markdown: Schema.String }),
  success: Schema.Struct({ url: Schema.String }),
}) {}

export const PostAnswerLive = PostAnswer.make(
  Effect.gen(function* () {
    const comment = yield* GitHub.CreateIssueComment(yield* Repo);

    return Effect.fn(function* ({ issue, markdown }) {
      const posted = yield* comment({ issue_number: issue, body: markdown }).pipe(Effect.orDie);
      return { url: posted.html_url };
    });
  }),
).pipe(Layer.provide(GitHub.CreateIssueCommentHttp));
```

The outer Effect runs where the process is yielded, so bindings it declares are part of the deploy. A tool with nothing to build passes the handler alone: `Add.make(({ a, b }) => ({ sum: a + b }))`.

Bind in that outer Effect, never outside the tool: a tool may use only what it binds while it is built, and a handler that uses a client bound elsewhere (one it closed over or was handed) fails that call with `CapabilityDenied`.

More: [Declare a tool](https://alchemy.run/ai/tools#declare-a-tool), [Use a binding](https://alchemy.run/ai/tools#use-a-binding), [A tool uses only what it binds](https://alchemy.run/ai/tools#a-tool-uses-only-what-it-binds).

## A tool that fails

Declare the failure. The model reads its `_tag` and fields and can act on it.

```typescript
export class InsufficientFunds extends Schema.TaggedError<InsufficientFunds>()("InsufficientFunds", {
  balance: Schema.Number,
}) {}

export class Withdraw extends AI.Tool<Withdraw>()("withdraw", {
  description: "Withdraw money from an account.",
  parameters: Schema.Struct({ amount: Schema.Number }),
  success: Schema.Struct({ balance: Schema.Number }),
  failure: InsufficientFunds,
}) {}
```

More: [Fail with a declared error](https://alchemy.run/ai/tools#fail-with-a-declared-error).

## A tool that works in the sandbox

`AI.Sandbox` is the sandbox of the session the call belongs to. Using it makes the Layer require `AI.Sandboxes`.

```typescript
export const RunTestsLive = RunTests.make(
  Effect.fn(function* () {
    const sandbox = yield* AI.Sandbox;
    const result = yield* sandbox.exec(["npm", "test"]).pipe(Effect.orDie);
    return { exitCode: result.exitCode };
  }),
);
```

More: [Work in the sandbox](https://alchemy.run/ai/tools#work-in-the-sandbox).

## Coding tools

`AI.Bash`, `AI.Read`, `AI.Edit`, `AI.Write`, `AI.Grep`, `AI.Glob`, or all six as `AI.CodingTools`. They are names: provide `Pi.CodingTools` or `OpenCode.CodingTools`, and an `AI.Sandboxes` Layer. On Claude Managed Agents, `AIAWS.ManagedAgentsCodingTools` are Claude's own, and need no other sandbox.

More: [Mention them in a process](https://alchemy.run/ai/coding-tools#mention-them-in-a-process).

## Models

```typescript
// src/Models.ts
import * as AI from "@alchemy.run/ai";
import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
import * as Layer from "effect/Layer";

export class Smart extends AI.Model<Smart>()("smart") {}
export class Fast extends AI.Model<Fast>()("fast") {}

export const ModelsLive = Layer.mergeAll(
  AICloudflare.Model(Smart, { model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast" }),
  AICloudflare.Model(Fast, { model: "@cf/meta/llama-3.1-8b-instruct-fast" }),
);
```

On Anthropic, use `AIAnthropic.Model` from `@alchemy.run/ai/Anthropic`, with `@effect/ai-anthropic` installed. The key is read from `ANTHROPIC_API_KEY`:

```typescript
export const SmartLive = AIAnthropic.Model(Smart, { model: "claude-opus-5-5" });
```

Claude on Amazon Bedrock takes the same `parameters`, and signs with the host's IAM role instead of a key. Use `AIAWS.Model` for Bedrock's other models:

```typescript
export const SmartLive = AIAWS.AnthropicModel(Smart, { model: "us.anthropic.claude-opus-5-5" });
```

Through a Cloudflare AI Gateway, it takes the same `parameters` again. Pass `apiKey` to send a key from the Worker, or declare a `Cloudflare.AI.ProviderKey` in the Stack to keep it on the gateway. With neither, the account's Unified Billing pays:

```typescript
export const SmartLive = AICloudflare.AnthropicModel(Smart, {
  model: "claude-opus-5-5",
  gateway: Gateway,
});
```

On Google Cloud's Vertex AI, it signs in as the host's service account:

```typescript
export const SmartLive = AIGCP.AnthropicModel(Smart, { model: "claude-opus-5-5" });
```

On Microsoft Foundry, it signs in as the host's identity. The model has to be deployed on the account first:

```typescript
export const SmartLive = AIAzure.AnthropicModel(Smart, {
  model: "claude-opus-5-5",
  account: Foundry,
});
```

Pi and OpenCode cache their prompts on Claude by themselves, for 5 minutes. Pass `parameters: { cache_control: { type: "ephemeral", ttl: "1h" } }` to keep them for an hour, or `cache_control: null` to turn it off.

On OpenAI, use `AIOpenAI.Model` from `@alchemy.run/ai/OpenAI`, with `@effect/ai-openai` installed. The key is read from `OPENAI_API_KEY`:

```typescript
export const FastLive = AIOpenAI.Model(Fast, { model: "gpt-5.4-mini" });
```

OpenAI's models on a cloud take the same `parameters` as `AIOpenAI.Model`, and sign in as that cloud's Claude does. On Amazon Bedrock:

```typescript
export const FastLive = AIAWS.OpenAIModel(Fast, { model: "us.openai.gpt-6-luna" });
```

Through a Cloudflare AI Gateway, with the same choice of who pays:

```typescript
export const FastLive = AICloudflare.OpenAIModel(Fast, { model: "gpt-6-luna", gateway: Gateway });
```

On Vertex AI, once Google has given the project access to them:

```typescript
export const FastLive = AIGCP.OpenAIModel(Fast, { model: "gpt-6-luna" });
```

On Azure, with the model deployed by `Azure.CognitiveServices.Deployment`:

```typescript
export const FastLive = AIAzure.OpenAIModel(Fast, { model: "gpt-6-luna", account: OpenAI });
```

`AI.DefaultModel(Smart)` is required by every process. A mentioned model can be chosen at `start`, per message (`{ model: Fast }`), or by a session when it starts another.

More: [Back it with an LLM](https://alchemy.run/ai/models#back-it-with-an-llm), [Use Anthropic](https://alchemy.run/ai/models#use-anthropic), [Use Claude through Cloudflare AI Gateway](https://alchemy.run/ai/models#use-claude-through-cloudflare-ai-gateway), [Prompt caching](https://alchemy.run/ai/models#prompt-caching), [Use OpenAI](https://alchemy.run/ai/models#use-openai), [Use OpenAI on Amazon Bedrock](https://alchemy.run/ai/models#use-openai-on-amazon-bedrock), [Use OpenAI through Cloudflare AI Gateway](https://alchemy.run/ai/models#use-openai-through-cloudflare-ai-gateway), [Set the default model](https://alchemy.run/ai/models#set-the-default-model).

## State a session keeps

`AI.ThreadState` is typed state every session has, stored beside its transcript. The model never reads it.

```typescript
// src/Phase.state.ts
export class Phase extends AI.ThreadState("phase", {
  schema: Schema.Struct({ phase: Schema.Literals(["research", "draft", "publish"]) }),
  initial: { phase: "research" },
}) {}

// in a tool: the state of the session whose model made the call
export const AdvanceLive = Advance.make(
  Effect.fn(function* () {
    yield* Phase.set({ phase: "draft" });
  }),
);

// from outside: name the session
yield* engineer.get(taskId).state(Phase).update((state) => ({ ...state, phase: "publish" }));
```

More: [Thread state](https://alchemy.run/ai/thread-state), [Read and write it from outside](https://alchemy.run/ai/thread-state#read-and-write-it-from-outside).

## Delegation

A tool or a model may list Effect RPC middleware. A session of a process that mentions it is started `as` what the middleware provides, and every call runs through the middleware as that person:

```typescript
export class Refund extends AI.Tool<Refund>()("refund", {
  description: "Refund one of the customer's orders.",
  parameters: Schema.Struct({ orderId: Schema.String }),
  success: Schema.Struct({ refunded: Schema.String }),
  middleware: [Session], // provides Customer, a RequestContext
}) {}

export class Smart extends AI.Model<Smart>()("smart", { middleware: [Session, SpendCap] }) {}

yield* support.start("ada-1", { as: Customer.context("ada"), model: Smart });
```

- A handler reads `yield* Customer` only when its tool lists a middleware that provides it.
- A middleware that only says who is calling needs no Layer; one that checks something (`requires: Customer`) needs one where the process runs.

More: [Delegation](https://alchemy.run/ai/delegation).

## An MCP server

```typescript
// src/Docs.mcp.ts
export class Docs extends AI.McpServer<Docs>()("docs") {}

export const DocsLive = Docs.layer(
  McpClient.layerHttp({
    name: "my-agent",
    version: "1.0.0",
    protocol: McpProtocol.v2025_11_25,
    url: "https://docs.example.com/mcp",
  }).pipe(Layer.provide(FetchHttpClient.layer)),
);
```

Mentioning `${Docs}` grants every tool the server offers.

More: [Declare a server](https://alchemy.run/ai/mcp-servers#declare-a-server).
