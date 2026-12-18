# @alchemy.run/braintrust

Manage Braintrust projects, datasets, experiments, prompts, functions, scores, tags, automations, views, environments, AI secrets, MCP servers, roles, groups, ACLs, service tokens, and ingest keys with [Alchemy](https://alchemy.run).

## Install

```bash
pnpm add @alchemy.run/braintrust alchemy effect
```

## Quick start

```ts
import * as Braintrust from "@alchemy.run/braintrust";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "BraintrustApp",
  {
    providers: Braintrust.providers(),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const project = yield* Braintrust.Project("AppProject", {
      name: "my-ai-app",
    });

    const dataset = yield* Braintrust.Dataset("EvalDataset", {
      project_id: project.id,
      name: "golden-examples",
      description: "Golden evaluation cases",
    });

    return { projectId: project.id, datasetId: dataset.id };
  }),
);
```

See the [Braintrust provider documentation](https://alchemy.run/docs/braintrust) for setup, resources, and runtime bindings.
