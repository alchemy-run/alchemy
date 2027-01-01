# @alchemy.run/cloudflare-runtime

Cloudflare Workers runtime and build integrations for Alchemy.

- `@alchemy.run/cloudflare-runtime/core` — local Workers runtime
- `@alchemy.run/cloudflare-runtime/rolldown` — Rolldown plugin
- `@alchemy.run/cloudflare-runtime/vite` — Vite plugin

## Upstream references

- Cloudflare Workers SDK: [`b2bcd66cb72e37683f467be18117fe7b71964ec8`](https://github.com/cloudflare/workers-sdk/tree/b2bcd66cb72e37683f467be18117fe7b71964ec8)

The runtime was last compared with miniflare, `workers-shared` and
`workflows-shared` at this commit. Vite plugin parity is tracked separately in
[`src/vite/PARITY.md`](./src/vite/PARITY.md).

## Keeping up with upstream

**workerd is pinned to an exact version** in the workspace catalog, as
miniflare pins it. workerd refuses a compatibility date later than its own
build, so a version range could install an older workerd than the default date
below was chosen for, and every Worker without a date of its own would fail to
start.

**`DEFAULT_COMPATIBILITY_DATE` follows the pinned workerd's build date**, as
miniflare's `DEFAULT_COMPAT_DATE` does. Raise them together.
`withDefaultFlags` still adds `new_module_registry` for Workers that set a date
of their own before 2026-11-17. From that date workerd turns it on by default
and warns about the flag, as it does for any flag that is already a default.

**Local Artifacts** ports the [Git backend and namespace Worker](https://github.com/cloudflare/workers-sdk/tree/61eacca214a9533f41fac98d732f1cfdd905ddf6/packages/miniflare/src/plugins/artifacts)
and the [Git relay](https://github.com/cloudflare/workers-sdk/pull/17182).
The first local binding starts a namespace host with its own loopback Git
listener. Workers in the same runtime layer share that host across reloads.
Only one layer can own a namespace in a storage directory at a time.
Run `pnpm test:core test/bindings/Artifacts.test.ts` here with Git 2.32 or
newer and `git http-backend` available. Workflow events are not simulated.

**Upstream changes left out on purpose:**

| Upstream change | Why it isn't ported |
| --- | --- |
| Starting local Workflows from Artifacts events (`triggers.events`) | The local Artifacts plugin runs without event subscriptions. |
| Rotating the container session when a Worker's container configuration changes | Containers are adopted by name, as before this sync. Rotating sessions would mean reworking `Docker.ts` for a case that isn't a regression. |
| Removing containers left by a process that was killed (`SIGKILL`, out of memory) | Upstream's exit-hook cleanup can't run then either. Graceful exits are covered by the scope finalizer. Leftovers carry the `alchemy.runtime` label, so `docker ps -aq --filter label=alchemy.runtime` finds them. |
| Strict `.assetsignore` decoding when deploying | That change is in Wrangler's deploy path. Alchemy's local asset handling decodes strictly; deploying lives in `packages/cloudflare`. |
| `/cdn-cgi/image/` URL transformations and their `allowed_origins` | Alchemy's local Images binding mocks `cf.image` fetches only. Porting it is a new transform worker plus a config surface, for a feature no Alchemy Worker declares yet. |
| Pulling a Durable Object-managed Container image from its `jurisdictions`' registry | Alchemy's Container has no `jurisdictions` prop, so every image is pulled as written or from the default registry. |
| Local `realtimekit`, `otlp`, `federated_credentials` and `oidc_tokens` bindings | Alchemy Workers don't have these bindings yet. Each becomes a small remote binding once `packages/cloudflare` adds it. |
| Socket errors on refused loopback WebSocket upgrades | Alchemy's loopback server doesn't accept upgrades on Node sockets, so there is no refused upgrade to handle. |
| Miniflare's Node APIs: `unsafeEvictDurableObject()`, `listDurableObjectIds()`, Workflow introspection | Alchemy's runtime has no counterpart to these test-harness APIs. |
| The Local Explorer and local OTLP observability | Alchemy has no local dashboard; telemetry goes through `Cloudflare.Telemetry`. |
