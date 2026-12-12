# @alchemy.run/auth0

[Auth0](https://auth0.com) for [Alchemy](https://alchemy.run). Manage an Auth0 tenant from your stack through the Management API.

```sh
npm install alchemy @alchemy.run/auth0 effect
```

Declare applications, APIs, connections, organizations, roles, Actions and tenant settings in your stack, and call the Management API from Workers, Lambdas and Actions through typed bindings.

```typescript
// alchemy.run.ts
import * as Alchemy from "alchemy";
import * as Auth0 from "@alchemy.run/auth0";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "Identity",
  {
    providers: Auth0.providers(),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const orders = yield* Auth0.ResourceServer("Orders", {
      scopes: [{ value: "read:orders" }],
    });
    const worker = yield* Auth0.Client("Worker", {
      appType: "non_interactive",
      grantTypes: ["client_credentials"],
    });
    yield* Auth0.ClientGrant("WorkerReadsOrders", {
      clientId: worker.clientId,
      audience: orders.identifier,
      scope: ["read:orders"],
    });
    return { audience: orders.identifier, clientId: worker.clientId };
  }),
);
```

Store the tenant domain, client ID and client secret in a profile:

```sh
alchemy profile edit --add Auth0
```

In CI, set `AUTH0_DOMAIN`, `AUTH0_CLIENT_ID` and `AUTH0_CLIENT_SECRET`.

## Learn more

- [Auth0 on alchemy.run](https://alchemy.run/auth0)
- [What is Auth0?](https://alchemy.run/auth0/what-is-auth0)
- [Setup](https://alchemy.run/auth0/setup)
- [Applications and APIs](https://alchemy.run/auth0/applications)
- [Bindings and scopes](https://alchemy.run/auth0/bindings-and-scopes)
