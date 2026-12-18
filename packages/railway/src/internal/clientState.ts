import { Credentials, type Config as CredentialsConfig } from "@distilled.cloud/railway";
import { sha256 } from "alchemy/Util/sha256";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Semaphore from "effect/Semaphore";

/**
 * Compute a SHA-256 hex digest identifying a resolved Railway `Credentials`
 * value (`apiBaseUrl`, `tokenKind`, and `token`) without retaining the raw
 * secret in memory.
 */
const credentialDigestOf = (resolved: CredentialsConfig): Effect.Effect<string> =>
  sha256(`${resolved.apiBaseUrl}\0${resolved.tokenKind}\0${Redacted.value(resolved.token)}`);

/**
 * Compute a credential digest for the ambient `Credentials` service when
 * present, falling back to a stable sentinel key when absent.
 */
export const currentCredentialsDigest: Effect.Effect<string> = Effect.gen(function* () {
  const credentialsOption = yield* Effect.serviceOption(Credentials);
  if (Option.isNone(credentialsOption)) return "no-credentials";
  const resolved = yield* credentialsOption.value;
  return yield* credentialDigestOf(resolved);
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

// Railway enforces workspace 30-second create rate-limit windows across stacks
// in one process. Lazily initialize the process-wide gate on first use and key
// per credential digest so sibling stacks wait on the window instead of racing.
let createGate: CreateGateFn | undefined;
export const withCreateGate: CreateGateFn = (digest, run) =>
  Effect.suspend(() => (createGate ??= makeCreateGateUnsafe())(digest, run));
