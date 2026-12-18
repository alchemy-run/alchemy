import { Query } from "@distilled.cloud/core/query";
import { Credentials, type Config as CredentialsConfig, Railway } from "@distilled.cloud/railway";
import { sha256 } from "alchemy/Util/sha256";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Hash from "effect/Hash";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Semaphore from "effect/Semaphore";

class SingleflightKey<Arg> implements Equal.Equal {
  constructor(
    readonly scopedKey: string,
    readonly arg: Arg,
  ) {}

  [Equal.symbol](that: Equal.Equal): boolean {
    return that instanceof SingleflightKey && this.scopedKey === that.scopedKey;
  }

  [Hash.symbol](): number {
    return Hash.string(this.scopedKey);
  }
}

/**
 * Compute a SHA-256 hex digest identifying a resolved Railway `Credentials`
 * value (`apiBaseUrl`, `tokenKind`, and `token`) without retaining the raw
 * secret in memory.
 */
export const credentialDigestOf = (resolved: CredentialsConfig): Effect.Effect<string> =>
  sha256(`${resolved.apiBaseUrl}\0${resolved.tokenKind}\0${Redacted.value(resolved.token)}`);

/**
 * Compute a credential digest for the ambient `Credentials` service when
 * present, falling back to stable sentinel keys when absent or invalid.
 */
export const currentCredentialsDigest: Effect.Effect<string> = Effect.gen(function* () {
  const credentialsOption = yield* Effect.serviceOption(Credentials);
  if (Option.isNone(credentialsOption)) return "no-credentials";
  const resolved = yield* Effect.result(credentialsOption.value);
  if (Result.isFailure(resolved)) return "invalid-credentials";
  return yield* credentialDigestOf(resolved.success);
});

const makeSingleflight = <Arg, A, E, R>(options: {
  readonly key: (arg: Arg) => string;
  readonly lookup: (arg: Arg) => Effect.Effect<A, E, R>;
  readonly capacity?: number;
}): Effect.Effect<(arg: Arg) => Effect.Effect<A, E, R>> =>
  Effect.gen(function* () {
    const cache = yield* Cache.makeWith(
      (entry: SingleflightKey<Arg>) => options.lookup(entry.arg),
      {
        capacity: options.capacity ?? 256,
        requireServicesAt: "lookup",
        timeToLive: () => Duration.zero,
      },
    );
    return Effect.fnUntraced(function* (arg: Arg) {
      const digest = yield* currentCredentialsDigest;
      if (digest === "invalid-credentials") {
        return yield* options.lookup(arg);
      }
      return yield* Cache.get(cache, new SingleflightKey(`${digest}\0${options.key(arg)}`, arg));
    });
  });

type KeyedLock = <A, E, R>(key: string, effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;

const makeKeyedLockUnsafe = (): KeyedLock => {
  const gates = new Map<string, { readonly sem: Semaphore.Semaphore; active: number }>();
  return <A, E, R>(key: string, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const existing = gates.get(key);
        if (existing !== undefined) {
          existing.active += 1;
          return existing.sem;
        }
        const sem = Semaphore.makeUnsafe(1);
        gates.set(key, { sem, active: 1 });
        return sem;
      }),
      (sem) => Semaphore.withPermits(sem, 1)(effect),
      () =>
        Effect.sync(() => {
          const entry = gates.get(key);
          if (entry === undefined) return;
          if (entry.active <= 1) {
            gates.delete(key);
          } else {
            entry.active -= 1;
          }
        }),
    );
};

export const queryEnvironmentConfig = Query.fn((args: { id: string; projectId?: string }) => ({
  config: Railway.environment({
    id: args.id,
    ...(args.projectId !== undefined && args.projectId.length > 0
      ? { projectId: args.projectId }
      : {}),
  }).config,
}));

// Railway enforces workspace 30-second create rate-limit windows and a volume
// burst limit, so concurrent stacks in one process contend across separate
// Layer instances. Lazily initialize each process-wide gate on first use and
// key per credential digest so sibling stacks wait on the window rather than
// racing each other's retry budget.
let volumeCreateGate: KeyedLock | undefined;
export const withVolumeCreateGate: KeyedLock = (key, effect) =>
  Effect.suspend(() => (volumeCreateGate ??= makeKeyedLockUnsafe())(key, effect));

type CreateGateFn = <A, E, R>(
  digest: string,
  run: (
    readLastAcceptedAt: Effect.Effect<number | undefined>,
    recordAcceptedAt: (acceptedAt: number) => Effect.Effect<void>,
  ) => Effect.Effect<A, E, R>,
) => Effect.Effect<A, E, R>;

const makeCreateGateUnsafe = (): CreateGateFn => {
  const createGateLock = makeKeyedLockUnsafe();
  const createTimestamps = new Map<string, number>();

  return <A, E, R>(
    digest: string,
    run: (
      readLastAcceptedAt: Effect.Effect<number | undefined>,
      recordAcceptedAt: (acceptedAt: number) => Effect.Effect<void>,
    ) => Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> =>
    createGateLock(
      digest,
      run(
        Effect.sync(() => createTimestamps.get(digest)),
        (acceptedAt) =>
          Effect.sync(() => {
            createTimestamps.set(digest, acceptedAt);
          }),
      ),
    );
};

let createGate: CreateGateFn | undefined;
export const withCreateGate: CreateGateFn = (digest, run) =>
  Effect.suspend(() => (createGate ??= makeCreateGateUnsafe())(digest, run));

export interface CachedWorkspace {
  readonly id: string;
  readonly name: string;
}

const WORKSPACE_CACHE_CAPACITY = 32;

interface RailwayClientStateShape {
  readonly getWorkspace: <E, R>(
    digest: string,
    lookup: Effect.Effect<CachedWorkspace, E, R>,
  ) => Effect.Effect<CachedWorkspace, E, R>;
  readonly readEnvironmentConfig: typeof queryEnvironmentConfig;
  readonly bumpEnvWriteSeq: (environmentId: string) => Effect.Effect<void>;
  readonly withEnvironmentConfigLock: KeyedLock;
}

export class RailwayClientState extends Context.Service<
  RailwayClientState,
  RailwayClientStateShape
>()("Railway::ClientState") {}

export const makeRailwayClientState: Effect.Effect<RailwayClientStateShape> = Effect.gen(
  function* () {
    const workspaceLock = makeKeyedLockUnsafe();
    const workspaces = new Map<string, CachedWorkspace>();

    const getWorkspace = <E, R>(
      digest: string,
      lookup: Effect.Effect<CachedWorkspace, E, R>,
    ): Effect.Effect<CachedWorkspace, E, R> =>
      Effect.suspend(() => {
        const cached = workspaces.get(digest);
        if (cached !== undefined) return Effect.succeed(cached);
        return workspaceLock(
          digest,
          Effect.suspend(() => {
            const rechecked = workspaces.get(digest);
            if (rechecked !== undefined) return Effect.succeed(rechecked);
            return lookup.pipe(
              Effect.tap((workspace) =>
                Effect.sync(() => {
                  if (workspaces.size >= WORKSPACE_CACHE_CAPACITY) {
                    const oldest = workspaces.keys().next().value;
                    if (oldest !== undefined) workspaces.delete(oldest);
                  }
                  workspaces.set(digest, workspace);
                }),
              ),
            );
          }),
        );
      });

    const envWriteSeq = yield* Ref.make<Readonly<Record<string, number>>>({});
    const getEnvWriteSeq = (environmentId: string) =>
      Ref.get(envWriteSeq).pipe(
        Effect.map((table) => (Object.hasOwn(table, environmentId) ? table[environmentId]! : 0)),
      );
    const bumpEnvWriteSeq = (environmentId: string) =>
      environmentId.length === 0
        ? Effect.void
        : Ref.update(envWriteSeq, (table) => ({
            ...table,
            [environmentId]: (Object.hasOwn(table, environmentId) ? table[environmentId]! : 0) + 1,
          }));

    const readEnvironmentConfigBySeq = yield* makeSingleflight({
      key: (args: { readonly id: string; readonly projectId?: string; readonly seq: number }) =>
        `${args.id}\0${args.projectId ?? ""}\0${args.seq}`,
      lookup: (args: { readonly id: string; readonly projectId?: string; readonly seq: number }) =>
        queryEnvironmentConfig(
          args.projectId !== undefined
            ? { id: args.id, projectId: args.projectId }
            : { id: args.id },
        ),
    });
    const readEnvironmentConfig: typeof queryEnvironmentConfig = (args) =>
      getEnvWriteSeq(args.id).pipe(
        Effect.flatMap((seq) => readEnvironmentConfigBySeq({ ...args, seq })),
      );

    const rawEnvironmentConfigLock = makeKeyedLockUnsafe();
    const withEnvironmentConfigLock: KeyedLock = (key, effect) =>
      rawEnvironmentConfigLock(key, effect.pipe(Effect.ensuring(bumpEnvWriteSeq(key))));

    return {
      getWorkspace,
      readEnvironmentConfig,
      bumpEnvWriteSeq,
      withEnvironmentConfigLock,
    };
  },
);

export const RailwayClientStateLive = Layer.effect(RailwayClientState, makeRailwayClientState);
