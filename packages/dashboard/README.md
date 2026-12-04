# @alchemy.run/dashboard

A dashboard for the stacks in a Cloudflare state store (`Cloudflare.state()`), which you deploy to
your own Cloudflare account. It lists every stack and stage of the store and draws each stage as a
diagram: every resource shows by name, as a box or in the boxes it belongs to, with its addresses,
schedules and status, and a line from each box to the boxes it uses.

The page reads again by itself while its tab is visible: the lists of stacks and stages every 10
seconds, and the open stage every 2 seconds while it changes and every 10 seconds otherwise. A read
of a stage is one request to the store for each of its rows.

The dashboard reads the store through a service binding to the store's Worker, with the store's
bearer token from the account's Secrets Store. Alchemy state holds secrets in clear text, so the
dashboard's API never returns a whole resource state or stage output: it returns only listed fields,
URLs without a query, fragment or credentials (it leaves out any other URL), and only the origins of
the URLs of a stage output.

## Use it in a stack

```sh
pnpm add -D alchemy @alchemy.run/cloudflare @alchemy.run/dashboard effect @effect/platform-node
```

`@alchemy.run/dashboard/Worker` is the predefined Worker. Yield its default export:

```ts
// alchemy.run.ts
import * as Cloudflare from "@alchemy.run/cloudflare";
import Dashboard from "@alchemy.run/dashboard/Worker";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "alchemy-dashboard",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const dashboard = yield* Dashboard;
    return { url: dashboard.url };
  }),
);
```

The Worker runs on workers.dev and reads the state store of the Cloudflare account that the stack
deploys to. Cloudflare Access lets in only the members of that account, and they sign in with their
own Cloudflare account: the address goes straight to the Cloudflare sign-in. The Worker keeps the
[UI state](#the-ui-state) in a Durable Object.

These variables of the shell that deploys are optional:

| Variable                     | Effect                                               | Default                                                         |
| ---------------------------- | ---------------------------------------------------- | --------------------------------------------------------------- |
| `DASHBOARD_NAME`             | The name of the Worker and of its Access application | `alchemy-dashboard` at `prod`, else `alchemy-dashboard-<stage>` |
| `DASHBOARD_DOMAIN`           | A custom domain in a zone of the account             | workers.dev                                                     |
| `ALCHEMY_STATE_STORE_WORKER` | The Worker name of the state store                   | `alchemy-state-store`                                           |
| `ALCHEMY_SECRETS_STORE_NAME` | The name of the Secrets Store with the store's token | `default_secrets_store`                                         |

[`examples/cloudflare-dashboard`](../../examples/cloudflare-dashboard) is this stack.

## Build the Worker yourself

For other needs, such as another Access rule, write the Worker class yourself.
`@alchemy.run/dashboard` gives an Effect, `alchemyDashboard()`, which needs three services:
`AlchemyState`, which reads the stacks, `Gate`, which says who may read them, and `UiState`, which
keeps the [UI state](#the-ui-state). Your class completes it with layers from
`@alchemy.run/dashboard/Cloudflare`, and your stack yields it:

```ts
// src/dashboard.ts
import * as Cloudflare from "@alchemy.run/cloudflare";
import { alchemyDashboard } from "@alchemy.run/dashboard";
import {
  AccessGate,
  CloudflareStateStore,
  dashboardWorkerProps,
  DurableObjectUiState,
} from "@alchemy.run/dashboard/Cloudflare";
import { Effect, Layer } from "effect";

export default class Dashboard extends Cloudflare.Worker<Dashboard>()(
  "Dashboard",
  {
    ...dashboardWorkerProps,
    main: import.meta.url,
    name: "alchemy-dashboard",
    access: {
      name: "alchemy-dashboard",
      // Everyone with an email address of one domain.
      policies: [{ decision: "allow", include: [{ emailDomain: "example.com" }] }],
    },
  },
  alchemyDashboard().pipe(
    Effect.provide(Layer.mergeAll(CloudflareStateStore(), AccessGate, DurableObjectUiState)),
  ),
) {}
```

The predefined Worker is such a class: [`src/Worker.ts`](./src/Worker.ts).

`@alchemy.run/dashboard/Cloudflare` has:

- `CloudflareStateStore(options?)`: `AlchemyState` from the account's state store. `worker` is the
  store's Worker name, `alchemy-state-store` by default, and `secretsStore` is `{ name }` or
  `{ storeId }` of the Secrets Store with the store's token, `default_secrets_store` by default. The
  store's Worker and its token are looked up, never managed: destroying the stack leaves them.
- `AccessGate`: lets in only a request with a valid Cloudflare Access token of the Worker's own
  `access` application. The Worker checks the token itself (signature by the team's keys, the
  application's audience, the expiry), so in the seconds after a first deploy, before the Access
  application is in front of the Worker, `/api/*` answers 403 and no data. Cloudflare does not give
  `ctx.access` to a Worker with static assets, so the gate does not use it. The person of a caller
  is the token's `sub`; a service token has none, and is refused. Its sign-out is the Access logout
  on the dashboard's host, `/cdn-cgi/access/logout`, which ends the Access session.
- `DurableObjectUiState`: `UiState` in a SQLite Durable Object, `DashboardUiStateObject`, that the
  Worker hosts. The Worker's name, the class name `DashboardUiState` and the instance name
  `ui-state` are the address of the data: a new name of one of them starts from an empty state, and
  removing the Worker removes it.
- `dashboardWorkerProps`: the compatibility date, the UI as static assets with the single-page
  fallback, `/api/*` to the Worker first, observability without invocation logs (a request URL names
  stacks and stages), and Durable Object code updated at once on a deploy.

## What the Cloudflare account needs

- Cloudflare Zero Trust, turned on once in the account.
- A deploy credential that may write Access applications and read identity providers: the API token
  permissions "Access: Apps and Policies Write" and "Access: Identity Providers Read". An
  `alchemy login` has them.
- The "Cloudflare" login method in the Zero Trust organization. Cloudflare adds it to a newly
  created Zero Trust organization as the default login method, with "Restrict to account members"
  on. An organization made before that adds it once: in the Cloudflare dashboard, go to **Zero
  Trust** > **Integrations** > **Identity providers**, select **Add new identity provider**, select
  **Cloudflare**, turn on **Restrict to account members**, and select **Save**. Or declare it in a
  stack that you keep (destroying that stack removes the method):

  ```ts
  yield * Cloudflare.Access.IdentityProvider("Cloudflare", { type: "cloudflare" });
  ```

Access on a Worker refuses WebSocket connections; the dashboard uses none.

## The UI state

The server keeps the UI state, and its answer replaces the browser's copy on each load:

- The moved and resized boxes of the diagrams are one state for everyone. The last write of a stack
  wins; other people's changes show on the next load.
- Each person has their own state, in parts that are written one at a time: the stack list (its
  folded groups and open stacks), the desktop panes (the list open or closed, and the widths), the
  pane that a phone shows, and the theme. A phone's pane and a desktop's widths do not overwrite
  each other.

The browser keeps a copy of all of it in its local storage and draws from it at once, so the first
paint shows the last state; what the person changes before the server answers wins and is written.
The details open on the stage when the address names no box (`?box=`).

## The API

Every route is under `/api`, and passes the gate first. Stack names can hold `/`, so they are query
parameters. The schemas of the answers are in `src/internal/Schema.ts` and
`src/internal/UiStateSchema.ts`.

- `/api/health`: `{ ok, stateStoreVersion }`, or `503` when the store cannot be read or has a
  version that the dashboard does not read.
- `/api/session`: `{ signOut }`, the address that ends the session, or `null` when the gate has
  none.
- `/api/stacks`: `{ stacks }`.
- `/api/stages?stack=<stack>`: `{ stack, stages }`.
- `/api/stage?stack=<stack>&stage=<stage>`: for a stage of at most 20 resources, `complete: true`
  with the stage's diagram, a summary of each resource and the origins of the URLs of the stage
  output. For a larger stage, `complete: false` with its first 20 rows and `nextAfter`.
- `/api/stage/rows?stack=<stack>&stage=<stage>&after=<fqn>`: the rows strictly after `after`, at
  most 20, and `nextAfter`, null after the last row.
- `/api/ui-state`: `{ boxes, personal }`, with the parts that the caller's person saved.
- `PUT /api/ui-state/boxes?stack=<stack>`: replaces the box changes of the stack; `{}` removes them.
- `PUT /api/ui-state/personal/<part>`: replaces one part of the caller's person's state: `stackList`
  (`{ foldedGroups, openStacks }`), `desktopPanes`
  (`{ leftDesktopOpen, leftDesktopWidthPx, rightDesktopWidthPx }`, widths from 160 to 10000),
  `mobilePane` (`"left"`, `"main"` or `"right"`) or `theme` (`"dark"` or `"light"`).

The other routes are `GET`. A `PUT` needs a JSON body of at most 64 KiB and
`content-type: application/json`, and a request with an `Origin` of another site answers `403`.

Cloudflare allows a Worker request 32 calls to service bindings, so a request reads at most 20 rows
of the store. The UI reads the other rows of a larger stage and draws the diagram from all of them.

A request that the gate refuses answers `403`. A failed request to the store answers `502` with the
operation and the store's status.

## Develop the dashboard

```sh
pnpm --filter @alchemy.run/dashboard dev
```

The dev server serves the UI and the API over a mock store with sample stacks, through the same
dashboard Effect, client and sanitizer as the Worker. It needs no Cloudflare account. It keeps the
UI state in memory, for one person, until it stops.

The UI in `ui/` is built with Effect UI (`effect/ui`). The tests of the UI's logic
(`ui/*.story.test.ts`) are Effect UI Stories and Scenes, beside their components. `pnpm test` runs
them with the tests in `test/`. The build puts the UI in `lib/ui`, which the published package
holds, so a stack that installs it builds nothing.

## Resource types

`src/internal/ResourceType/ResourceTypes.generated.ts` gives each resource type its name, a
[Lucide](https://lucide.dev) icon, a colour and a category. A type with no entry shows with the
segments of its tag after the provider as its name, and the `box` icon.

`pnpm resource-types:check` lists each type that a `Resource(...)` or `Platform(...)` call in
`packages/*/src` declares and that has no entry. It is no part of the tests.

For each such type, add an entry to `scripts/resource-types/resourceTypes.input.ts`: a name, a
Lucide icon, a colour and a category, one entry per line, or its tag in `defaultResourceTypes` to
use the default. Then run `pnpm resource-types:generate`, which also reads from GitHub the entries
of [pull request #1441](https://github.com/alchemy-run/alchemy/pull/1441) by David J. Felix, where
the map started. `scripts/resource-types/resourceTypes.haiku.input.ts` holds the entries that Claude
Haiku picked.
