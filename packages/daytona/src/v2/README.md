# @alchemy.run/daytona/v2

[Daytona v2](https://www.daytona.io) for [Alchemy](https://alchemy.run): sandboxes, images, snapshots, volumes, secrets and projects on Daytona's project-scoped API (`https://api.daytona.com`), built on [`@distilled.cloud/daytona/v2`](https://github.com/alchemy-run/distilled).

It ships in `@alchemy.run/daytona` beside v0 (`@alchemy.run/daytona`), imported from `@alchemy.run/daytona/v2`, so v0 stacks keep working while new ones target v2. See [Moving from v0](#moving-from-v0).

```sh
pnpm add alchemy @alchemy.run/daytona effect
```

## Sign in

```sh
alchemy profile edit --add DaytonaV2
```

Pick **Sign in** for Daytona's device login. The session refreshes itself, and it can do what an API key can't: manage the organization and projects, and mint the project API keys runtime bindings use. Pick **API key** to store a project or organization key instead.

In CI, set `DAYTONA_V2_API_KEY` (or `DAYTONA_API_KEY`, the variable Daytona's own v2 SDKs read), or `DAYTONA_JWT_TOKEN` with `DAYTONA_PROJECT_ID`. A pasted token doesn't refresh. To deploy bindings without a user session, give them an existing key with `{ apiKey }`.

## Deploy time and request time

There are two ways to get a sandbox:

- **Declared** (`DaytonaV2.Sandbox`): the stack owns it. Use it for long-lived boxes such as a shared dev box, a preview environment, or a sandbox that runs your own program. Reach it at runtime with `ConnectSandbox`. A sandbox's program keeps the credentials of its bindings in a gateway; for a sandbox that runs only your own code, provide `Gateway.Unprotected` (`alchemy/Gateway`) to keep them in the sandbox.
- **Created at request time** (`DaytonaV2.CreateSandbox`): a Worker, Lambda or container creates sandboxes as requests arrive, one per user, tenant, job or agent. This is how most v2 apps use Daytona. The stack owns only the images and snapshots they boot from.

```typescript
// src/Images.ts — built at deploy
import * as DaytonaV2 from "@alchemy.run/daytona/v2";

export const Base = DaytonaV2.Image("Base", { image: "node:22-bookworm" });

/** Base with the repository cloned, captured at deploy. */
export const Warm = DaytonaV2.Image("Warm", {
  from: Base,
  run: ["git clone --depth 1 https://github.com/sindresorhus/is /home/daytona/repo"],
});
```

```typescript
// src/Api.ts — sandboxes created per request
const sandboxes = yield* DaytonaV2.CreateSandbox(Warm);

const sandbox = yield* sandboxes.getOrCreate(`dev-${user}`, {
  persistent: true,
  lifecyclePolicy: {
    idleExpiry: "15 minutes",
    onIdleTimeout: "stop",
    timeout: "8 hours",
    onTimeout: "stop",
  },
});
const out = yield* sandbox.exec("git log -1", { cwd: "/home/daytona/repo" });
```

Provide `DaytonaV2.CreateSandboxHttp` on the host. At deploy, the binding mints a project API key for that host with only the sandbox permissions it needs.

## Creating sandboxes at request time

`create(input)` and `getOrCreate(name, input)` take these options. Every one is optional.

| Option | What it sets | Default |
| --- | --- | --- |
| `image` | Image name or `img_…` id to boot | the binding's base `Image`, else Daytona's default image |
| `snapshot` | Snapshot to restore, memory and disk | the binding's base `Snapshot` |
| `name` | Sandbox name (not unique in v2) | random, with the binding's `prefix` |
| `labels` | Labels; `alchemy.*` keys are reserved | none |
| `env` | Environment variables | none |
| `secrets` | `{ ENV_VAR: "secret-name" }` | none |
| `networkPolicy` | `{ blockAll, allowDomains, allowCidrs, outboundProxy }` | the project's default (open egress unless changed) |
| `cpu`, `memoryMib`, `diskMib` | Reserved cores (1 core = 2 vCPUs), MiB, MiB | platform minimums |
| `coresMax`, `memoryMaxMib`, `diskMaxMib` | What the sandbox can grow to | 16 cores, none, 262144 MiB |
| `persistent` | Keep disk across stop/start and memory across pause/resume | `false` |
| `lifecyclePolicy.timeout` / `onTimeout` | Wall-clock lifetime, and `stop`, `pause` or `delete` when it ends | the project's lifecycle defaults, else 300 s, then `delete` (ephemeral) or `pause` (persistent) |
| `lifecyclePolicy.idleExpiry` / `onIdleTimeout` | Idle time (min 60 s), and the action then | off |
| `lifecyclePolicy.wakeOnRequest` | Start a stopped persistent sandbox on incoming traffic | `false` |
| `regionId` | Region, such as `earth` (anywhere) | project default, then organization default, then `earth` |
| `ports` | Ports exposed at start | none |
| `mounts` | Volumes (`MountVolume` references or `CreateVolume` handles) | none |
| `spot`, `user` | Interruptible capacity; default OS user | `false`; image default |
| `createTimeout` | How long `create` waits for `running` | 5 minutes (Daytona's own limit is 1 hour) |
| `idempotencyKey` | `Idempotency-Key` for the create | new per call |
| `wait` | Wait for `running`; `false` returns an `AcceptedSandbox` as soon as Daytona accepts the create | `true` |

Set the lifetime explicitly. `timeout` always applies: it can't be turned off, and it restarts on every start and resume. When you leave it out, the project's lifecycle defaults decide (set them with `DaytonaV2.Project`'s `lifecyclePolicy`), then the platform default, which is short: **300 s, after which an ephemeral sandbox is deleted and a persistent one paused** (read from a live project's effective policy). A declared `Sandbox` that runs a `main` program defaults instead to the longest timeout the organization allows (its plan's cap, such as 24 hours), read at deploy; after that its `onTimeout` action runs, so set `persistent`, `onTimeout: "pause"` and `wakeOnRequest` for a server that should come back on traffic. Restoring a snapshot keeps the snapshot's resources, env, secrets, network policy and volumes, so only `name`, `labels`, `lifecyclePolicy`, `ports`, `regionId`, `createTimeout`, `idempotencyKey` and `wait` apply to it.

### One sandbox per user

Sandbox names aren't unique in v2, so a plain "look up by name, else create" races. `getOrCreate(name)` follows Daytona's own recipe. It finds a live sandbox labelled `name=<name>`, and starts or resumes it if it's stopped or paused. Otherwise it creates one with that label and an `Idempotency-Key` derived from the name and the request. Concurrent callers sending the same request send the same key, so they all get the same sandbox back. That holds for callers of the same binding (its owner labels are part of the request); keep per-request data out of `input`. Two concurrent wakes of a stopped sandbox also converge. With `regionId`, only a sandbox in that region counts as found.

### Returning before the sandbox runs

```typescript
const accepted = yield* sandboxes.create({ wait: false }); // status "pending"
// later, e.g. in another request:
const sandbox = yield* sandboxes.waitUntilRunning(accepted.sandboxId);
```

### Waiting until it can serve

`running` only means the machine booted. A server that the image's command or your program starts comes up after that:

```typescript
yield* sandbox.waitUntilReady({ port: 3000 }, { timeout: "1 minute" }); // a listening port, 3000-9999
yield* sandbox.waitUntilReady({ command: "test -f /tmp/ready" }); // a command that exits 0
```

### Finding, stopping and deleting

| Action | Call | Notes |
| --- | --- | --- |
| Find by labels | `sandboxes.search({ labels: { user } })` | Results can be briefly stale after a change. |
| Read state | `sandbox.getSandbox({})` | Pass `wait: "stopped"` to block up to 60 s. |
| Start / stop | `sandbox.startSandbox()` / `sandbox.stopSandbox()` | Needs a persistent sandbox. |
| Pause / resume | `sandbox.pauseSandbox()` / `sandbox.resumeSandbox()` | Needs a persistent, running sandbox with no volume mounted. |
| Restart | `sandbox.restartSandbox()` | Memory and processes are lost. |
| Delete | `sandboxes.delete(sandboxId)` | Succeeds if the sandbox is already gone. |

v2 has no archive operation, so there is no `autoArchive`. To keep a sandbox cheaply, stop it (disk kept) or pause it (memory kept). Prefer stop: it wakes in 0.6–0.85 s, a paused sandbox in ~2.5 s (see [fast starts](#images-snapshots-and-fast-starts)).

## Images, snapshots and fast starts

- **`Image`**: a filesystem to boot from. It comes from a registry image, a Dockerfile (inline, or with a build context), or a warm image (`from` plus `run` commands, captured at deploy). This is what v0 called a snapshot.
- **`Snapshot`**: a full memory and disk capture of a running persistent Linux sandbox. Restoring one brings back its running processes. A sandbox with a volume mounted can't be snapshotted.
- At request time, `CreateSnapshot.capture({ sandboxId, name })` takes a memory and disk snapshot, and `CreateImage.capture({ sandboxId, name })` a disk-only image, of a running sandbox; either can be the boot source of new sandboxes.

The image's `CMD` or `ENTRYPOINT` runs as the sandbox's entrypoint session on every boot, including after stop and start (Daytona hands `CMD` to a shell); read its output with `sandbox.getSandboxLogs()`. v2 has no per-sandbox start-command option.

Time from the request until the sandbox runs commands, as the `Lifecycle` suite measured it against a live project (small image, default resources):

| Start | Time |
| --- | --- |
| Start a stopped sandbox (`getOrCreate`) | 0.6–0.85 s |
| Cold from an image | ~0.75 s |
| Resume from pause | ~2.5 s |
| Restore a memory snapshot | ~2.7 s |

Daytona's `status` and `started_at` fields can lag a second or two behind the sandbox: a sandbox that already runs commands may still read `pending` or `assigned`. The bindings return at the first `running`.

A stopped sandbox wakes fastest: starting it takes 0.6–0.85 s, against ~2.5 s to resume a paused one. So stop idle sandboxes (`onIdleTimeout: "stop"`, `onTimeout: "stop"`) unless their memory and running processes must survive; pause only those.

A resumed or restored sandbox comes back with its processes running, so it can serve sooner than a cold boot whose server still has to start.

**There are no warm pools.** v2 has no native pool or pre-warm feature. The closest are `forkSandbox()` on a running persistent sandbox (it copies memory too) and restoring a snapshot. A pool you keep yourself is a set of already-created sandboxes, so per-user `env`, `secrets`, `networkPolicy` and `mounts` can't be preset in them. Set them when you hand a sandbox out (network with `sandbox.setSandboxNetworkPolicy(...)`, secrets with the API's `setSandboxSecrets`), and keep volumes off pooled sandboxes. v2's reservations are something else: a paid, per-period Mac rental for macOS sandboxes, not a pool.

## Secrets

```typescript
export const OpenAI = DaytonaV2.Secret("OpenAI", {
  name: "OPENAI_API_KEY",
  value: Config.Redacted("OPENAI_API_KEY"),
  allowedDomains: ["api.openai.com"],
});
```

- **Name:** the name is the environment variable the secret appears as, so give it an environment-variable name. Daytona v2 doesn't yet put a secret under a variable of another name (`binding a secret to a variable of another name is not available yet`), so attach it as `secrets: { OPENAI_API_KEY: "OPENAI_API_KEY" }`.
- **What the sandbox sees:** the variable holds a placeholder. Daytona's proxy swaps in the real value only in **HTTPS request headers** (such as `Authorization` or `X-Api-Key`; Basic credentials are decoded first) sent to `allowedDomains`. Bodies, query strings and plain HTTP are never substituted, and the proxy rewrites the value back to the placeholder in responses, so an echo service can't show it: check an authenticated call's status instead.
- **Allowed hosts:** `allowedDomains` is required. It takes hostnames, `*.` wildcards, or `["*"]`. It belongs to the secret, not to each sandbox that uses it.
- **Rotation:** running Linux sandboxes get a new value or a new set of allowed domains without a restart. Other sandboxes get it when they next start.

## Volumes

- Each sandbox works on its own copy of a volume, and writes reach the volume in the background.
- Other sandboxes see changes only after they pull (`sandbox.volumes.pullVolume(...)`), and a new sandbox may not see the latest writes yet.
- Daytona states no time limit for when writes land.
- **Don't keep a live SQLite database (or anything that relies on file locks) on a volume.** Locks don't work across copies, and recent writes can be missing.
- A mounted volume blocks pause and snapshot.
- Deleting a volume fails while a sandbox uses it.

## Webhooks

`DaytonaV2.Webhooks` turns on Svix delivery for the organization. Add endpoints and pick event types in the Daytona portal; the v2 API can't create endpoints.

Sandbox events are `v2.sandbox.created` and `v2.sandbox.status_changed`, which carries `from_status` and the sandbox. Verify each delivery in a Cloudflare Worker:

```typescript
fetch: Effect.gen(function* () {
  const request = yield* HttpServerRequest;
  const event = yield* DaytonaV2.constructEvent({
    payload: yield* request.text,
    headers: request.headers,
    secret: yield* Config.Redacted("DAYTONA_WEBHOOK_SECRET"), // the endpoint's whsec_… secret
  });
  if (Option.isSome(event) && event.value.type === "v2.sandbox.status_changed") {
    yield* Effect.logInfo(`${event.value.sandbox.id}: ${event.value.from_status} → ${event.value.sandbox.status}`);
  }
  return HttpServerResponse.empty({ status: 204 });
}),
```

Delivery order isn't guaranteed, so order events by `occurred_at`. Drop repeats by their `svix-id`.

## Moving from v0

| v0 (`@alchemy.run/daytona`) | v2 (`@alchemy.run/daytona/v2`) |
| --- | --- |
| `Snapshot` (an image to boot from) | `Image` |
| none | `Snapshot` (memory + disk of a running sandbox) |
| `autoStopInterval` / `autoArchiveInterval` / `autoDeleteInterval` | `lifecyclePolicy` (`idleExpiry` + `onIdleTimeout`, `timeout` + `onTimeout`); no archive |
| `WarmPool` | none (see above) |
| organization API key | project API key, organization API key, or a signed-in session |

Both packages can sit in one stack while you move. To bring v0 sandboxes across, use the `MigrateV0` binding: `listV0Sandboxes`, `getV0MigrationSummary` and `createV0SandboxImport`.

## Reference

The full API reference is generated from the source: <https://alchemy.run/providers/daytonav2/reference/sandbox>.
