# @alchemy.run/anthropic

[Claude Managed Agents](https://platform.claude.com/docs/en/managed-agents/overview) for [Alchemy](https://alchemy.run). Declare agents, the environments they run in, their credentials, memory and skills as code, and start sessions from your own Workers and Functions.

```sh
npm install alchemy @alchemy.run/anthropic effect
```

An agent, the container it runs in, and a deployment that runs it every weekday morning:

```typescript
// alchemy.run.ts
import * as Alchemy from "alchemy";
import * as Anthropic from "@alchemy.run/anthropic";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "Agents",
  {
    providers: Anthropic.providers(),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const agent = yield* Anthropic.Agent("Reporter", {
      model: "claude-opus-5-5",
      system: "You write a short daily report of yesterday's orders.",
      tools: [{ type: "agent_toolset_20260401" }],
    });

    const environment = yield* Anthropic.Environment("Sandbox", {
      networking: { type: "limited", allowedHosts: ["api.example.com"] },
    });

    const deployment = yield* Anthropic.Deployment("DailyReport", {
      agent: { id: agent.agentId, version: agent.version },
      environment: environment.environmentId,
      initialEvents: [
        { type: "user.message", content: [{ type: "text", text: "Write the daily report." }] },
      ],
      schedule: { expression: "0 9 * * 1-5", timezone: "America/Los_Angeles" },
      budget: { type: "limit", maxListCost: { currency: "USD", amount: "500" } },
    });

    return { agentId: agent.agentId, deploymentId: deployment.deploymentId };
  }),
);
```

Every change to the agent stores a new version, and the deployment follows it.

## Learn more

- [Anthropic on alchemy.run](https://alchemy.run/anthropic)
- [Setup](https://alchemy.run/anthropic/setup)
