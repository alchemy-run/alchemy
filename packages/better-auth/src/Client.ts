import { createAuthClient } from "better-auth/client";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";

/**
 * A browser call to Better Auth failed: the request never got an answer
 * (`status` is `undefined`), or Better Auth answered with an error.
 */
export class BetterAuthClientError extends Data.TaggedError("BetterAuthClientError")<{
  readonly message: string;
  /** The HTTP status Better Auth answered with, or `undefined` when it wasn't reached. */
  readonly status: number | undefined;
  /** Better Auth's error code, such as `INVALID_EMAIL_OR_PASSWORD`. */
  readonly code: string | undefined;
  readonly cause?: unknown;
}> {}

/** The failure a client call resolves with: Better Auth's `{ data: null, error }`. */
interface FetchError {
  readonly message?: string | undefined;
  readonly code?: string | undefined;
  readonly status: number;
  readonly statusText: string;
}

type Succeeded<R> = R extends { readonly error: null; readonly data: infer A } ? A : never;

/**
 * Better Auth's browser client with every call as an Effect: same path and
 * arguments, succeeding with the call's `data` and failing with
 * {@link BetterAuthClientError}. Members that aren't calls (`useSession`,
 * `$store`) are left out; use the raw client for those.
 */
export type BetterAuthClient<Client> = {
  readonly [
    K in keyof Client as K extends `$${string}` | `use${string}` ? never : K
  ]: Client[K] extends (...args: infer Args) => Promise<infer R>
    ? ((...args: Args) => Effect.Effect<Succeeded<R>, BetterAuthClientError>) &
        BetterAuthClient<Omit<Client[K], keyof Function>>
    : Client[K] extends object
      ? BetterAuthClient<Client[K]>
      : never;
};

const toEffect = (call: () => Promise<unknown>) =>
  Effect.tryPromise({
    try: call,
    catch: (cause) =>
      new BetterAuthClientError({
        message: cause instanceof Error ? cause.message : String(cause),
        status: undefined,
        code: undefined,
        cause,
      }),
  }).pipe(
    Effect.flatMap((result) => {
      const { data, error } = result as { data: unknown; error: FetchError | null };
      return error === null
        ? Effect.succeed(data)
        : Effect.fail(
            new BetterAuthClientError({
              message: error.message ?? error.statusText,
              status: error.status,
              code: error.code,
            }),
          );
    }),
  );

const effectify = (target: unknown): unknown =>
  new Proxy(target as object, {
    get: (raw, key) =>
      // Never look like a thenable, so the client can be returned from an Effect.
      key === "then" ? undefined : effectify(Reflect.get(raw, key)),
    apply: (raw, thisArg, args) =>
      toEffect(() => Reflect.apply(raw as (...args: unknown[]) => Promise<unknown>, thisArg, args)),
  });

/**
 * Effectify a Better Auth browser client, such as one from `createAuthClient`
 * with your plugins: `client.signIn.social({ provider })` becomes an Effect.
 *
 * ### Call Better Auth from the browser
 * **Example:** Sign in, read the session, sign out
 * ```typescript
 * import { createAuthClient } from "better-auth/client";
 * import * as BetterAuthClient from "@alchemy.run/better-auth/Client";
 *
 * const auth = BetterAuthClient.fromClient(createAuthClient());
 *
 * const session = yield* auth.getSession();
 * yield* auth.signIn.social({ provider: "github", callbackURL: "/" });
 * yield* auth.signOut();
 * ```
 */
export const fromClient = <Client extends object>(client: Client): BetterAuthClient<Client> =>
  effectify(client) as BetterAuthClient<Client>;

/**
 * Better Auth's browser client, with every call as an Effect. Takes the same
 * options as `createAuthClient`; with none, it talks to Better Auth on the
 * page's own origin.
 *
 * ### Call Better Auth from the browser
 * **Example:** A client on the page's origin
 * ```typescript
 * import * as BetterAuthClient from "@alchemy.run/better-auth/Client";
 *
 * const auth = BetterAuthClient.make();
 *
 * const session = yield* auth.getSession();
 * ```
 */
export const make = <const Options extends Parameters<typeof createAuthClient>[0] = {}>(
  options?: Options,
) => fromClient(createAuthClient<NonNullable<Options>>(options));
