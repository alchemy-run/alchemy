import { type Config as CredentialsConfig } from "@distilled.cloud/railway";
import { sha256 } from "alchemy/Util/sha256";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Semaphore from "effect/Semaphore";

/**
 * Compute a SHA-256 hex digest identifying a resolved Railway `Credentials`
 * value (`apiBaseUrl`, `tokenKind`, and `token`) without retaining the raw
 * secret in memory.
 */
export const credentialDigestOf = (resolved: CredentialsConfig): Effect.Effect<string> =>
  sha256(`${resolved.apiBaseUrl}\0${resolved.tokenKind}\0${Redacted.value(resolved.token)}`);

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
}

export class RailwayClientState extends Context.Service<
  RailwayClientState,
  RailwayClientStateShape
>()("Railway::ClientState") {}

export const makeRailwayClientState: Effect.Effect<RailwayClientStateShape> = Effect.sync(() => {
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

  return { getWorkspace };
});

export const RailwayClientStateLive = Layer.effect(RailwayClientState, makeRailwayClientState);
