import * as events from "@distilled.cloud/daytona-v2/Events";
import * as sandboxes from "@distilled.cloud/daytona-v2/sandboxes";
import { type BaseRuntimeContext, RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Random from "effect/Random";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";
import {
  CreateSandbox,
  type CreateSandboxClient,
  type CreateSandboxOptions,
  type ScopedDaytonaV2Sandbox,
  type ScopedSandboxEventsConnection,
} from "./CreateSandbox.ts";
import { NameOutsidePrefix } from "./CreateVolume.ts";
import { makeOwnerLabels, makeProjectAccess, withOwnerLabels } from "./DaytonaBindings.ts";
import type { Image } from "./Image.ts";
import { waitForStatus } from "./internal/Wait.ts";
import { volumeIdOf, type VolumeMount } from "./MountVolume.ts";
import { SnapshotRestoreUnsupportedProps } from "./Sandbox.ts";
import { makeSandboxClient } from "./SandboxClient.ts";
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

const SNAPSHOT_UNSUPPORTED_RUNTIME_FIELDS = [
  "persistent",
  "cpu",
  "cores_max",
  "memory_mib",
  "memory_max_mib",
  "disk_mib",
  "disk_max_mib",
  "cpu_arch",
  "cpu_type",
  "desktop",
  "user",
  "spot",
  "env",
  "network_policy",
  "secrets",
] as const;

const isGone = (status: string) =>
  status === "deleted" || status === "deleting" || status === "lost";

const isBaseResource = (
  value: Image | Snapshot | CreateSandboxOptions | undefined,
): value is Image | Snapshot =>
  value !== undefined &&
  typeof value === "object" &&
  "Type" in value &&
  (value.Type === "DaytonaV2.Image" || value.Type === "DaytonaV2.Snapshot");

/** {@link CreateSandbox} over Daytona v2's HTTP API; works on any host. */
export const CreateSandboxHttp = Layer.effect(
  CreateSandbox,
  Effect.gen(function* () {
    const access = yield* makeProjectAccess;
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
      const purpose = `${base?.LogicalId ?? ""}Sandboxes`;
      const { authorize } = yield* access(
        purpose,
        [
          "read:sandboxes",
          "write:sandboxes",
          "delete:sandboxes",
          "write:snapshots",
          "write:images",
        ],
        options?.apiKey === undefined ? undefined : { apiKey: options.apiKey },
      );
      const ownerLabels = yield* makeOwnerLabels;
      const isSnapshot = base?.Type === "DaytonaV2.Snapshot";
      const baseName = base ? yield* base.name : undefined;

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

      const checkEventTargets = (ids: ReadonlyArray<string | events.SubscribeId>) =>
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
        connection: events.SandboxEventsConnection,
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
      }): ScopedDaytonaV2Sandbox => {
        const baseClient = makeSandboxClient(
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
      const waitAndWrap = (id: string) =>
        authorize(
          waitForStatus({
            kind: "sandbox",
            id,
            observe: sandboxes.getSandbox({ sandbox_id: id, wait: "running", timeout_ms: 30_000 }),
            want: ["running"],
            fail: ["failed", "lost", "deleted"],
            reason: (s) => s.error,
            budget: "5 minutes",
          }),
        ).pipe(Effect.map(wrapSandbox));

      const client: CreateSandboxClient = {
        create: (input) =>
          Effect.gen(function* () {
            const name = yield* enforceCreateName(input?.name);
            const labels = withOwnerLabels(input?.labels, yield* ownerLabels);
            const { mounts, ...request } = input ?? {};
            if (isSnapshot && request.image === undefined && baseName !== undefined) {
              const badProps: string[] = [];
              if (mounts !== undefined && mounts.length > 0) badProps.push("mounts");
              for (const field of SNAPSHOT_UNSUPPORTED_RUNTIME_FIELDS) {
                if ((request as Record<string, unknown>)[field] !== undefined) {
                  badProps.push(field);
                }
              }
              if (badProps.length > 0) {
                return yield* new SnapshotRestoreUnsupportedProps({ props: badProps });
              }
              const snapshot = yield* baseName;
              const op = yield* authorize(
                sandboxes.createSandboxFromSnapshot({
                  snapshot,
                  name,
                  labels,
                  lifecycle_policy: request.lifecycle_policy,
                  ports: request.ports,
                  region_id: request.region_id,
                  region: request.region,
                  create_timeout_seconds: request.create_timeout_seconds,
                  idempotency_key: request.idempotency_key,
                  wait_seconds: request.wait_seconds ?? 30,
                }),
              );
              return yield* waitAndWrap(op.id);
            }
            const volumes = yield* resolveVolumes(mounts);
            const image =
              request.image ??
              (!isSnapshot && baseName !== undefined ? yield* baseName : undefined);
            const op = yield* authorize(
              sandboxes.createSandbox({
                ...request,
                name,
                image,
                labels,
                volumes,
                wait_seconds: request.wait_seconds ?? 30,
              }),
            );
            return yield* waitAndWrap(op.id);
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
            return yield* waitAndWrap(op.id);
          }),
        createFromSnapshot: (input) =>
          Effect.gen(function* () {
            const name = yield* enforceCreateName(input.name);
            const labels = withOwnerLabels(input.labels, yield* ownerLabels);
            const op = yield* authorize(
              sandboxes.createSandboxFromSnapshot({
                ...input,
                name,
                labels,
                wait_seconds: input.wait_seconds ?? 30,
              }),
            );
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
              events
                .connectSandboxEvents(eventOptions)
                .pipe(Effect.provide(Socket.layerWebSocketConstructorGlobal)),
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
