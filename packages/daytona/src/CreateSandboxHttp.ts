import type * as events from "@distilled.cloud/daytona/v2/Events";
import * as sandboxes from "@distilled.cloud/daytona/v2/sandboxes";
import { type BaseRuntimeContext, RuntimeContext, sanitizeKey } from "alchemy/RuntimeContext";
import { sha256Object } from "alchemy/Util/sha256";
import * as SecureRandom from "effect/crypto/SecureRandom";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Random from "effect/Random";
import * as Ref from "effect/Ref";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";
import {
  type AcceptedSandbox,
  BootSourceNameMissing,
  CreateSandbox,
  type CreateSandboxAcceptError,
  type CreateSandboxClient,
  type CreateSandboxInput,
  type CreateSandboxOptions,
  type ScopedDaytonaSandbox,
  type ScopedSandboxEventsConnection,
} from "./CreateSandbox.ts";
import { NameOutsidePrefix } from "./CreateVolume.ts";
import { Bind, makeOwnerLabels, withCredentials, withOwnerLabels } from "./DaytonaBindings.ts";
import type { Image } from "./Image.ts";
import { toLifecyclePolicyRequest, toNetworkPolicyRequest } from "./internal/Policies.ts";
import { volumeIdOf } from "./internal/Volumes.ts";
import { type StateFailed, StateTimeout, toSeconds, waitForStatus } from "./internal/Wait.ts";
import type { VolumeMount } from "./MountVolume.ts";
import { GpuSandboxImageRequired, SnapshotRestoreUnsupportedProps } from "./Sandbox.ts";
import {
  connectSandboxEvents,
  makeSandboxClient,
  type SandboxEventsConnection,
} from "./SandboxClient.ts";
import type { Snapshot } from "./Snapshot.ts";

const resolveVolumes = (mounts: ReadonlyArray<VolumeMount> | undefined) =>
  mounts === undefined
    ? Effect.succeed(undefined)
    : Effect.forEach(mounts, (m) =>
        Effect.map(volumeIdOf(m.volume), (volume) => ({
          volume,
          mount_path: m.path,
          subpath: m.subpath,
          read_only: m.readOnly,
        })),
      );

/** `CreateSandboxInput` fields a snapshot restore can't take: the snapshot fixes them. */
const SNAPSHOT_UNSUPPORTED_RUNTIME_FIELDS = [
  "persistent",
  "cpu",
  "coresMax",
  "memoryMib",
  "memoryMaxMib",
  "diskMib",
  "diskMaxMib",
  "user",
  "spot",
  "env",
  "networkPolicy",
  "secrets",
  "mounts",
  "class",
  "gpu",
  "gpuType",
  "kvm",
] as const;

/** The label `getOrCreate` finds a sandbox by, as Daytona's own SDKs stamp it. */
const NAME_LABEL = "name";

/**
 * `Idempotency-Key` for one sandbox per name: a hash of the create request as
 * it is sent (boot source, volumes and durations resolved, keys sorted), so
 * callers sending the same create converge on one sandbox, while a changed
 * create (a rebuilt base image, other options) never reuses a key Daytona
 * would refuse. `after` names a dead sandbox the key replayed, to step past it.
 * Fixed length, well under the 256-character limit.
 */
const nameKey =
  (after?: string) =>
  (request: object): Effect.Effect<string> =>
    Effect.map(sha256Object(request), (hex) =>
      after === undefined ? `name:sha256:${hex}` : `name:sha256:${hex}:after:${after}`,
    );

/** How long a create request may take before Daytona accepts it. */
const ACCEPT_TIMEOUT = "1 minute";

/** Delete-and-recreate cycles `getOrCreate` follows within Daytona's key-retention window. */
const MAX_DEAD_REPLAYS = 8;

const isGone = (status: string) =>
  status === "deleted" || status === "deleting" || status === "lost";

/** A sandbox that never runs again. */
const isDead = (status: string) => isGone(status) || status === "failed";

const isBaseResource = (
  value: Image | Snapshot | CreateSandboxOptions | undefined,
): value is Image | Snapshot =>
  value !== undefined &&
  typeof value === "object" &&
  "Type" in value &&
  (value.Type === "Daytona.Images.Image" || value.Type === "Daytona.Snapshots.Snapshot");

/**
 * Bind a boot source's name to the host. At runtime it fails when the host's
 * environment lacks it, rather than letting a create boot Daytona's default.
 */
const bindBootSourceName = (base: Image | Snapshot) =>
  Effect.gen(function* () {
    const name = yield* base.name;
    // Hosts store a bound value under its sanitized id, `<LogicalId>.name` here.
    const envKey = sanitizeKey(`${base.LogicalId}.name`);
    return name.pipe(
      Effect.flatMap((value) =>
        value
          ? Effect.succeed(value)
          : Effect.fail(new BootSourceNameMissing({ resource: base.LogicalId, envKey })),
      ),
    );
  });

/**
 * {@link CreateSandbox} over Daytona's HTTP API; works on any host.
 *
 * Binds a key with `read:sandboxes`, `write:sandboxes`, `delete:sandboxes`,
 * and `read:secrets` (attaching a project secret, or naming one as proxy
 * credentials), unless the binding is given an existing key. Daytona keys
 * hold project permissions only, so the key reaches every sandbox in the
 * project; `prefix` narrows the client, not the key.
 */
export const CreateSandboxHttp = Layer.effect(
  CreateSandbox,
  Effect.gen(function* () {
    const bind = yield* Bind;
    const random = yield* SecureRandom.SecureRandom;
    return Effect.fn(function* (
      baseOrOptions?: Image | Snapshot | CreateSandboxOptions,
      maybeOptions?: CreateSandboxOptions,
    ) {
      const base = isBaseResource(baseOrOptions) ? baseOrOptions : undefined;
      const options = isBaseResource(baseOrOptions)
        ? maybeOptions
        : (baseOrOptions ?? maybeOptions);
      const prefix = options?.prefix;
      const checkPrefix = (name: string) =>
        prefix !== undefined && !name.startsWith(prefix)
          ? Effect.fail(new NameOutsidePrefix({ objectName: name, prefix }))
          : Effect.void;
      const matchesPrefix = (name: string | null | undefined) =>
        prefix === undefined || (name !== undefined && name !== null && name.startsWith(prefix));
      const key = yield* bind`${base?.LogicalId ?? ""}Sandboxes`({
        permissions: [
          "read:sandboxes",
          "write:sandboxes",
          "delete:sandboxes",
          // Attaching a project secret, or naming one as proxy credentials, needs it.
          "read:secrets",
        ],
        apiKey:
          options?.apiKey === undefined || "apiKey" in options.apiKey
            ? options?.apiKey
            : { apiKey: options.apiKey },
      });
      const authorize = withCredentials(key);
      const ownerLabels = yield* makeOwnerLabels;
      const isSnapshot = base?.Type === "Daytona.Snapshots.Snapshot";
      const baseName = base ? yield* bindBootSourceName(base) : undefined;

      const enforceCreateName = (name: string | null | undefined) => {
        if (prefix === undefined) return Effect.succeed(name);
        if (name === undefined || name === null) {
          return Effect.map(
            Random.nextIntBetween(0, 0x7fffffff),
            (n) => `${prefix}${n.toString(36).padStart(7, "0")}`,
          );
        }
        return checkPrefix(name).pipe(Effect.as(name));
      };

      /** Fetch raw sandbox record (including terminal states) and enforce prefix; fail closed if missing. */
      const fetchRawAndCheckSandbox = (sandboxId: string) =>
        Effect.gen(function* () {
          const found = yield* authorize(
            sandboxes
              .getSandbox({ sandbox_id: sandboxId })
              .pipe(Effect.catchTag("NotFound", () => Effect.undefined)),
          );
          if (found === undefined) {
            if (prefix !== undefined) {
              return yield* new NameOutsidePrefix({ objectName: sandboxId, prefix });
            }
            return undefined;
          }
          if (prefix !== undefined) {
            yield* checkPrefix(found.name);
          }
          return found;
        });

      const fetchAndCheckSandbox = (sandboxId: string) =>
        Effect.gen(function* () {
          const found = yield* authorize(
            sandboxes.getSandbox({ sandbox_id: sandboxId }).pipe(
              Effect.map((s) => (isGone(s.status) ? undefined : s)),
              Effect.catchTag("NotFound", () => Effect.undefined),
            ),
          );
          if (found === undefined) return undefined;
          if (prefix !== undefined) {
            yield* checkPrefix(found.name);
          }
          return found;
        });

      const checkEventTargets = (ids: ReadonlyArray<string | events.SubscribeRequestIdsItem>) =>
        Effect.gen(function* () {
          if (prefix === undefined) return;
          if (ids.length === 0) {
            return yield* new NameOutsidePrefix({ objectName: "*", prefix });
          }
          for (const entry of ids) {
            const targetId = typeof entry === "string" ? entry : entry.id;
            const target = yield* fetchAndCheckSandbox(targetId);
            if (target === undefined) {
              return yield* new NameOutsidePrefix({ objectName: targetId, prefix });
            }
          }
        });

      const wrapEventsConnection = (
        connection: SandboxEventsConnection,
        runtimeContext: BaseRuntimeContext,
      ): ScopedSandboxEventsConnection =>
        prefix === undefined
          ? connection
          : {
              ...connection,
              subscribe: (ids) =>
                checkEventTargets(ids).pipe(
                  Effect.provideService(RuntimeContext, runtimeContext),
                  Effect.andThen(connection.subscribe(ids)),
                ),
            };

      const wrapSandbox = (s: {
        readonly id: string;
        readonly name: string;
        readonly region_id: string;
        readonly toolbox_proxy_url?: string | null | undefined;
      }): ScopedDaytonaSandbox => {
        const {
          createSnapshot: _snapshot,
          createImage: _image,
          ...baseClient
        } = makeSandboxClient(
          {
            id: s.id,
            name: s.name,
            regionId: s.region_id,
            toolboxProxyUrl: s.toolbox_proxy_url,
          },
          authorize,
        );
        if (prefix === undefined) return baseClient;
        return {
          ...baseClient,
          forkSandbox: (input) =>
            Effect.gen(function* () {
              const name = yield* enforceCreateName(input?.body?.name);
              return yield* baseClient.forkSandbox({
                ...input,
                body: { ...input?.body, name },
              });
            }),
          watchEvents: () =>
            Effect.gen(function* () {
              const runtimeContext = yield* RuntimeContext;
              const conn = yield* baseClient.watchEvents();
              return wrapEventsConnection(conn, runtimeContext);
            }),
        };
      };

      // Omit static create-time access tokens so `SandboxClient` uses a cached,
      // auto-refreshing `withSandboxToken` layer that never expires mid-session.
      const waitAndWrap = (
        id: string,
        budget: Duration.Input = "5 minutes",
        seen?: (status: string) => Effect.Effect<void>,
      ) =>
        authorize(
          waitForStatus({
            kind: "sandbox",
            id,
            observe: sandboxes
              .getSandbox({ sandbox_id: id, wait_exact: "running", timeout_ms: 30_000 })
              .pipe(Effect.tap((s) => seen?.(s.status) ?? Effect.void)),
            want: ["running"],
            fail: ["failed", "lost", "deleted"],
            reason: (s) => s.error,
            budget,
          }),
        ).pipe(Effect.map(wrapSandbox));

      const accepted = (op: sandboxes.SandboxCreateOperation): AcceptedSandbox => ({
        sandboxId: op.id,
        name: op.name,
        status: op.status,
        toolboxProxyUrl: op.toolbox_proxy_url,
        createTimeoutAt: op.create_timeout_at ?? undefined,
      });

      const acceptTimedOut = (name: string | undefined) =>
        Effect.fail(
          new StateTimeout({
            kind: "sandbox create",
            id: name ?? "(unnamed)",
            want: ["accepted"],
            last: undefined,
          }),
        );

      function create(
        input: CreateSandboxInput & { readonly wait: false },
      ): Effect.Effect<AcceptedSandbox, CreateSandboxAcceptError, RuntimeContext>;
      function create(
        input?: CreateSandboxInput & { readonly wait?: true },
      ): Effect.Effect<
        ScopedDaytonaSandbox,
        CreateSandboxAcceptError | sandboxes.GetSandboxError | StateTimeout | StateFailed,
        RuntimeContext
      >;
      function create(
        input: CreateSandboxInput,
      ): Effect.Effect<
        AcceptedSandbox | ScopedDaytonaSandbox,
        CreateSandboxAcceptError | sandboxes.GetSandboxError | StateTimeout | StateFailed,
        RuntimeContext
      >;

      function create(input: CreateSandboxInput = {}) {
        const wait = input.wait ?? true;
        // With the caller's own key a retry gets the same sandbox back, and `op`
        // may be another call's sandbox: nothing to clean up here.
        if (input.idempotencyKey !== undefined) {
          return Effect.gen(function* () {
            const op = yield* accept(input).pipe(
              Effect.timeoutOrElse({
                duration: ACCEPT_TIMEOUT,
                orElse: () => acceptTimedOut(input.name ?? undefined),
              }),
            );
            return wait ? yield* waitAndWrap(op.id, input.createTimeout) : accepted(op);
          });
        }
        // Without one, no caller can find the sandbox again, so don't leave one
        // behind. The create goes out under a key of its own and can't be
        // interrupted. If it hangs past ACCEPT_TIMEOUT, it may still have
        // landed: replaying it under that key returns that sandbox, which is
        // deleted. An interrupt, a failure or a timeout after acceptance also
        // deletes it.
        return Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            const own: CreateSandboxInput = {
              ...input,
              name: (yield* enforceCreateName(input.name)) ?? undefined,
              idempotencyKey: `create:${yield* random.uuidV4()}`,
            };
            // Bounded, so cleanup can't hold the mask; a failure names the sandbox to delete.
            const removeId = (id: string) =>
              authorize(sandboxes.deleteSandbox({ sandbox_id: id })).pipe(
                Effect.timeout(ACCEPT_TIMEOUT),
                Effect.catch((e) =>
                  Effect.logWarning(
                    `Daytona: couldn't delete sandbox ${id} after a failed create; delete it by hand (${String(e)})`,
                  ),
                ),
              );
            const op = yield* accept(own).pipe(
              Effect.timeoutOrElse({
                duration: ACCEPT_TIMEOUT,
                orElse: () =>
                  accept(own).pipe(
                    Effect.timeout(ACCEPT_TIMEOUT),
                    Effect.flatMap((landed) => removeId(landed.id)),
                    Effect.catch((e) =>
                      Effect.logWarning(
                        `Daytona: a timed-out create of ${own.name ?? "a sandbox"} may have left one behind; look for it by its labels (${String(e)})`,
                      ),
                    ),
                    Effect.andThen(acceptTimedOut(own.name ?? undefined)),
                  ),
              }),
            );
            const remove = removeId(op.id);
            yield* restore(Effect.void).pipe(Effect.onInterrupt(() => remove));
            if (!wait) return accepted(op);
            return yield* restore(waitAndWrap(op.id, input.createTimeout)).pipe(
              Effect.onError(() => remove),
            );
          }),
        );
      }

      /** Send the create and return once Daytona accepts it. */
      const accept = Effect.fnUntraced(function* (
        input: CreateSandboxInput,
        key: (request: object) => Effect.Effect<string | undefined> = () =>
          Effect.succeed(input.idempotencyKey),
      ) {
        const name = yield* enforceCreateName(input.name);
        const labels = withOwnerLabels(input.labels, yield* ownerLabels);
        const common = {
          name,
          labels,
          lifecycle_policy: toLifecyclePolicyRequest(input.lifecyclePolicy, false),
          ports: input.ports?.map((port) => ({ port })),
          region_id: input.regionId,
          create_timeout_seconds:
            input.createTimeout === undefined ? undefined : toSeconds(input.createTimeout),
        };
        const snapshot =
          input.snapshot ??
          (input.image === undefined && isSnapshot && baseName !== undefined
            ? yield* baseName
            : undefined);
        if (snapshot !== undefined) {
          const badProps = SNAPSHOT_UNSUPPORTED_RUNTIME_FIELDS.filter(
            (field) => input[field] !== undefined,
          );
          if (badProps.length > 0) {
            return yield* new SnapshotRestoreUnsupportedProps({ props: [...badProps] });
          }
        }
        let op: sandboxes.SandboxCreateOperation;
        if (snapshot !== undefined) {
          const request = { ...common, snapshot };
          op = yield* authorize(
            sandboxes.createSandboxFromSnapshot({
              ...request,
              idempotency_key: yield* key(request),
              // Return as soon as Daytona accepts the create; the waits are client-side.
              wait_seconds: 0,
            }),
          );
        } else {
          const request = {
            ...common,
            image:
              input.image ?? (!isSnapshot && baseName !== undefined ? yield* baseName : undefined),
            env: input.env,
            secrets: input.secrets
              ? Object.entries(input.secrets)
                  .sort(([a], [b]) => a.localeCompare(b))
                  .map(([env, secret]) =>
                    env === secret ? { name: secret } : { name: secret, env },
                  )
              : undefined,
            network_policy: toNetworkPolicyRequest(input.networkPolicy),
            cpu: input.cpu,
            cores_max: input.coresMax,
            memory_mib: input.memoryMib,
            memory_max_mib: input.memoryMaxMib,
            disk_mib: input.diskMib,
            disk_max_mib: input.diskMaxMib,
            user: input.user,
            volumes: yield* resolveVolumes(input.mounts),
          };
          if (input.class === "gpu") {
            if (request.image === undefined) {
              return yield* new GpuSandboxImageRequired({ sandboxName: name ?? "sandbox" });
            }
            const gpuRequest = {
              ...request,
              image: request.image,
              gpu: input.gpu ?? 1,
              gpu_type: input.gpuType,
            };
            op = yield* authorize(
              sandboxes.createGpuSandbox({
                ...gpuRequest,
                idempotency_key: yield* key(gpuRequest),
                wait_seconds: 0,
              }),
            );
          } else {
            const linuxRequest = {
              ...request,
              persistent: input.persistent,
              spot: input.spot,
              kvm: input.kvm,
            };
            op = yield* authorize(
              sandboxes.createSandbox({
                ...linuxRequest,
                idempotency_key: yield* key(linuxRequest),
                // Return as soon as Daytona accepts the create; the waits are client-side.
                wait_seconds: 0,
              }),
            );
          }
        }
        // An idempotent replay returns the first create's sandbox; keep it in prefix.
        yield* checkPrefix(op.name);
        return op;
      });

      /** Start or resume a sandbox that isn't running, then wait for `running`. */
      const wake = Effect.fnUntraced(function* (
        id: string,
        status: string,
        budget: Duration.Input,
        seen: (status: string) => Effect.Effect<void>,
      ) {
        // Long-poll to the next settled state: `wait` returns at `running` or at any
        // terminal state (`stopped`, `paused`), and another caller may have woken it.
        const settledSandbox =
          status === "stopping" || status === "pausing"
            ? yield* authorize(
                waitForStatus({
                  kind: "sandbox",
                  id,
                  observe: sandboxes
                    .getSandbox({ sandbox_id: id, wait: "running", timeout_ms: 30_000 })
                    .pipe(Effect.tap((s) => seen(s.status))),
                  want: ["stopped", "paused", "running"],
                  fail: ["failed", "lost", "deleted"],
                  reason: (s) => s.error,
                  budget,
                }),
              )
            : undefined;
        if (settledSandbox?.status === "running") return wrapSandbox(settledSandbox);
        const settled = settledSandbox?.status ?? status;
        // A concurrent caller's start or resume wins with 409; then just wait for it.
        if (settled === "stopped") {
          yield* authorize(sandboxes.startSandbox({ sandbox_id: id })).pipe(
            Effect.catchTag("Conflict", () => Effect.void),
          );
        }
        if (settled === "paused") {
          yield* authorize(sandboxes.resumeSandbox({ sandbox_id: id })).pipe(
            Effect.catchTag("Conflict", () => Effect.void),
          );
        }
        return yield* waitAndWrap(id, budget, seen);
      });

      /**
       * Start or resume a sandbox that isn't running, then wait for `running`,
       * all within one deadline, in-flight requests included.
       */
      const ensureRunning = (id: string, status: string, budget: Duration.Input = "5 minutes") =>
        Effect.gen(function* () {
          const last = yield* Ref.make(status);
          return yield* wake(id, status, budget, (s) => Ref.set(last, s)).pipe(
            Effect.timeoutOrElse({
              duration: budget,
              orElse: () =>
                Ref.get(last).pipe(
                  Effect.flatMap((seen) =>
                    Effect.fail(
                      new StateTimeout({ kind: "sandbox", id, want: ["running"], last: seen }),
                    ),
                  ),
                ),
            }),
          );
        });

      /**
       * The sandbox named `name`: labelled and actually named so, not deleted
       * or failed, judged by its current record (search results can lag a
       * change). With `includeFailed`, a failed one when no live one exists.
       */
      const findLive = (name: string, regionId?: string, includeFailed = false) =>
        Effect.gen(function* () {
          yield* checkPrefix(name);
          const page = yield* authorize(
            sandboxes.searchSandboxes({
              labels: JSON.stringify({ [NAME_LABEL]: name }),
              region_ids: regionId,
            }),
          );
          let failed: sandboxes.Sandbox | undefined;
          for (const listed of page.sandboxes) {
            if (listed.name !== name || isGone(listed.status)) continue;
            if (!includeFailed && isDead(listed.status)) continue;
            const existing = yield* authorize(
              sandboxes
                .getSandbox({ sandbox_id: listed.id })
                .pipe(Effect.catchTag("NotFound", () => Effect.undefined)),
            );
            if (existing === undefined || isGone(existing.status)) continue;
            if (!isDead(existing.status)) return existing;
            if (includeFailed) failed ??= existing;
          }
          return failed;
        });

      const client: CreateSandboxClient = {
        create,
        find: (name, options) =>
          findLive(name, options?.regionId, options?.includeFailed).pipe(
            Effect.map((found) =>
              found === undefined
                ? undefined
                : { sandbox: wrapSandbox(found), status: found.status },
            ),
          ),
        getOrCreate: (name, input) =>
          Effect.gen(function* () {
            // A bound boot source without a name fails before any request.
            if (
              baseName !== undefined &&
              input?.image === undefined &&
              input?.snapshot === undefined
            ) {
              yield* baseName;
            }
            const existing = yield* findLive(name, input?.regionId);
            if (existing !== undefined && existing.status === "running") {
              return wrapSandbox(existing);
            }
            if (existing !== undefined) {
              return yield* ensureRunning(existing.id, existing.status, input?.createTimeout);
            }
            const request = {
              ...input,
              name,
              labels: { ...input?.labels, [NAME_LABEL]: name },
              wait: false,
            };
            let op = yield* accept(request, nameKey());
            // The key replays a sandbox deleted since. Every caller derives the
            // same follow-up key from it, so they still converge on one sandbox.
            for (let replays = 0; isDead(op.status) && replays < MAX_DEAD_REPLAYS; replays++) {
              op = yield* accept(request, nameKey(op.id));
            }
            return yield* ensureRunning(op.id, op.status, input?.createTimeout);
          }),
        waitUntilRunning: (sandboxId) =>
          Effect.gen(function* () {
            // A prefix-scoped binding checks the sandbox first; that read can answer at once.
            if (prefix !== undefined) {
              const found = yield* fetchRawAndCheckSandbox(sandboxId);
              if (found?.status === "running") return wrapSandbox(found);
            }
            return yield* waitAndWrap(sandboxId);
          }),
        createMacos: (input) =>
          Effect.gen(function* () {
            const name = yield* enforceCreateName(input.name);
            const labels = withOwnerLabels(input.labels, yield* ownerLabels);
            const { mounts, ...request } = input;
            const volumes = yield* resolveVolumes(mounts);
            const op = yield* authorize(
              sandboxes.createMacosSandbox({
                ...request,
                name,
                labels,
                volumes,
                wait_seconds: request.wait_seconds ?? 30,
              }),
            );
            yield* checkPrefix(op.name);
            return yield* waitAndWrap(op.id);
          }),
        get: (sandboxId) =>
          fetchAndCheckSandbox(sandboxId).pipe(Effect.map((s) => (s ? wrapSandbox(s) : undefined))),
        list: (input) =>
          authorize(
            sandboxes.searchSandboxes
              .items({
                ...(prefix !== undefined ? { name_prefix: prefix } : {}),
                limit: input?.limit,
              })
              .pipe(
                Stream.filter((s) => !isGone(s.status) && matchesPrefix(s.name)),
                (stream) =>
                  input?.limit !== undefined ? Stream.take(stream, input.limit) : stream,
                Stream.runCollect,
                Effect.map((items) => [...items]),
              ),
          ),
        search: (input) =>
          Effect.gen(function* () {
            if (prefix !== undefined && input?.name_prefix !== undefined) {
              yield* checkPrefix(input.name_prefix);
            }
            const page = yield* authorize(
              sandboxes.searchSandboxes({
                ...input,
                name_prefix: input?.name_prefix ?? prefix,
                labels: input?.labels ? JSON.stringify(input.labels) : undefined,
              }),
            );
            return prefix === undefined
              ? page
              : { ...page, sandboxes: page.sandboxes.filter((s) => matchesPrefix(s.name)) };
          }),
        waitMany: (input) =>
          Effect.gen(function* () {
            const authorizedIds = new Set<string>();
            if (prefix !== undefined) {
              const ids = input.ids
                .split(",")
                .map((s) => s.trim())
                .filter((s) => s.length > 0);
              for (const id of ids) {
                const found = yield* fetchRawAndCheckSandbox(id);
                if (found !== undefined) authorizedIds.add(found.id);
              }
            }
            const res = yield* authorize(sandboxes.waitSandboxes(input));
            return prefix === undefined
              ? res
              : {
                  ...res,
                  sandboxes: res.sandboxes.filter((s) => authorizedIds.has(s.id)),
                };
          }),
        connectEvents: (eventOptions) =>
          Effect.gen(function* () {
            const runtimeContext = yield* RuntimeContext;
            if (prefix !== undefined) {
              const subs = eventOptions?.initialSubscriptions;
              if (subs === undefined || subs.length === 0) {
                return yield* new NameOutsidePrefix({ objectName: "*", prefix });
              }
              yield* checkEventTargets(subs);
            }
            const connection = yield* authorize(
              connectSandboxEvents(eventOptions).pipe(
                Effect.provide(Socket.layerWebSocketConstructorGlobal),
              ),
            );
            return wrapEventsConnection(connection, runtimeContext);
          }),
        delete: (sandboxId) =>
          Effect.gen(function* () {
            if (prefix !== undefined) {
              const found = yield* fetchAndCheckSandbox(sandboxId);
              if (found === undefined) return;
              yield* authorize(
                sandboxes.deleteSandbox({ sandbox_id: found.id }).pipe(
                  Effect.asVoid,
                  Effect.catchTag("NotFound", () => Effect.void),
                ),
              );
              return;
            }
            yield* authorize(
              sandboxes.deleteSandbox({ sandbox_id: sandboxId }).pipe(
                Effect.asVoid,
                Effect.catchTag("NotFound", () => Effect.void),
              ),
            );
          }),
      };
      return client;
    });
  }),
);
