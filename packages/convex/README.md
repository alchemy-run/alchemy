# @alchemy.run/convex

Convex for [Alchemy](https://alchemy.run). Declare Convex projects, deployments and keys in the same TypeScript program as the rest of your infrastructure, push your functions on every deploy, and call them from any host.

```sh
npm install alchemy @alchemy.run/convex convex effect
```

A project, a preview deployment per stage, and your functions:

```typescript
// alchemy.run.ts
import * as Convex from "@alchemy.run/convex";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "MyApp",
  { providers: Convex.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const project = yield* Convex.Project("App");
    const deployment = yield* Convex.Deployment("Backend", { project, type: "preview" });
    yield* Convex.Server.fromDirectory("Server", { rootDir: "." }).deploy({ deployment });
    return { url: deployment.url };
  }),
);
```

For a TypeScript backend, declare functions and components with `Convex.Server`, supply their implementations with `.make()`, and deploy it with the same `.deploy({ deployment })` call. Existing Convex projects keep their generated API and need no implementation Layer.

Inside a handler, `yield* Convex.QueryCtx`, `yield* Convex.MutationCtx`, or `yield* Convex.ActionCtx` gives you the [native Convex context](https://alchemy.run/convex/functions/queries-mutations-actions#use-the-native-convex-context). Providing it alongside the Effect helpers was inspired by [RJ Dellecese’s Confect](https://github.com/rjdellecese/confect).

Before upgrading an existing stage, [check its saved push resource](https://alchemy.run/convex/functions/functions#upgrading-an-existing-stage). Earlier versions of `Convex.Server` also recorded a `Convex.Functions` resource.

See the [Convex docs](https://alchemy.run/convex) to get started.
