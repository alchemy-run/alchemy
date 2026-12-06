# @alchemy.run/depot

Manage Depot build projects, CI configuration, Code repositories, registry
policies, network controls, and sandboxes with Alchemy.

```sh
pnpm add alchemy @alchemy.run/depot effect
```

Configure a Depot organization token and organization ID in your Alchemy
profile, or set `DEPOT_TOKEN` and `DEPOT_ORG_ID` in the deployment environment.

```typescript
import * as Depot from "@alchemy.run/depot";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

export default Alchemy.Stack("builds", {
  providers: Depot.providers(),
  state: Alchemy.localState(),
}, Effect.gen(function* () {
  const project = yield* Depot.Build.Project("Images", {});

  yield* Depot.Build.TrustPolicy("GitHub", {
    projectId: project.projectId,
    source: { provider: "github", owner: "my-org", repository: "app" },
  });

  return { projectId: project.projectId };
}));
```

Pass the stack's project ID to `depot/build-push-action` in a GitHub Actions
job with `id-token: write`.

- [Depot provider documentation](https://alchemy.run/depot)
- [Provider setup](https://alchemy.run/depot/setup)
