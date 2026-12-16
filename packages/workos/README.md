# @alchemy.run/workos

WorkOS for [Alchemy](https://alchemy.run). Declare AuthKit configuration (redirect and logout URIs, CORS origins, the JWT template, OAuth resources), webhook endpoints, and authorization permissions/roles in the same TypeScript program as the code that uses them.

```sh
npm install alchemy @alchemy.run/workos effect
```

```typescript
// alchemy.run.ts
import * as Alchemy from "alchemy";
import * as WorkOS from "@alchemy.run/workos";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export default Alchemy.Stack(
  "MyApp",
  {
    providers: Layer.mergeAll(WorkOS.providers()),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const hook = yield* WorkOS.WebhookEndpoint("WorkosHook", {
      endpointUrl: "https://example.com/api/inbound/workos",
      events: ["user.created", "organization_membership.created"],
    });
    yield* WorkOS.RedirectUri("ProdCallback", {
      uri: "https://example.com/api/auth/callback",
    });
    yield* WorkOS.Role("Editor", {
      slug: "editor",
      name: "Editor",
      permissions: ["posts:read"],
    });
    return { webhookId: hook.id };
  }),
);
```

## Authentication

Connect your account once with `alchemy profile edit --add WorkOS` and paste a WorkOS API key, or set `WORKOS_API_KEY` in CI. The key itself selects the environment (`sk_test_...` vs `sk_live_...`); the provider never switches environments for you.

## Learn more

- [WorkOS](https://workos.com)
- [Alchemy](https://alchemy.run)