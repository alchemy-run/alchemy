import type { Credentials } from "@distilled.cloud/bunny/Credentials";
import * as Binding from "alchemy/Binding";
import { CurrentRuntimeContext, sanitizeKey } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import type * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import * as BunnyBindings from "../BunnyBindings.ts";
import type { VideoLibrary } from "./VideoLibrary.ts";

/**
 * Shared scaffolding for the HTTP-backed Stream bindings.
 *
 * The stream API takes a video library's own key as the `AccessKey`, and a
 * library has two: a read-only one and one that reads and writes. A binding
 * binds the one its access level needs, with the library's id, into the
 * host's env through {@link BunnyBindings.Bind}, and reads them back on the
 * first call. The host holds no account-scoped key.
 *
 * NOT exported from `index.ts`.
 */

/** What a binding may do to the library's videos, which picks the key. */
export type LibraryAccess = "read" | "write";

/** The env vars a stream binding sets on its host, per library and access level. */
export const libraryEnv = (logicalId: string, access: LibraryAccess) => {
  const prefix = sanitizeKey(`ALCHEMY_BUNNY_STREAM_${logicalId}`);
  return {
    id: `${prefix}_ID`,
    key: `${prefix}_${access === "read" ? "READ" : "WRITE"}_KEY`,
  };
};

/** What a distilled `stream` operation needs from its caller. */
type StreamContext = Credentials | HttpClient.HttpClient;

/** A bound library: its id, and calls made with its key. */
export interface BoundLibrary {
  /** Id of the library, read on the first call and kept for the life of the instance. */
  readonly libraryId: Effect.Effect<number>;
  /** The layer a `stream` call outside {@link call} and {@link items} is provided with. */
  readonly credentials: Layer.Layer<StreamContext>;
  /** Call a `stream` operation on the library: `libraryId` comes from the binding. */
  readonly call: <I extends { libraryId: number }, A, E>(
    operation: (input: I) => Effect.Effect<A, E, StreamContext>,
    input: Omit<I, "libraryId">,
  ) => Effect.Effect<A, E>;
  /** Stream every item of a paginated `stream` operation on the library. */
  readonly items: <I extends { libraryId: number }, A, E>(
    operation: (input: I) => Stream.Stream<A, E, StreamContext>,
    input: Omit<I, "libraryId">,
  ) => Stream.Stream<A, E>;
}

/** A library value that can't be read where the binding was acquired. */
const unbound = (library: VideoLibrary, what: string) =>
  Effect.die(
    new Error(
      `Bunny.Stream: the ${what} of video library ${library.LogicalId} is not bound here. ` +
        `Bind the library on a host (a Worker, a Function, an Edge Script) or in an Action.`,
    ),
  );

export const makeHttpLibraryBinding = <Client>(options: {
  access: LibraryAccess;
  /** Label the binding: ``(bind, library) => bind`Bunny.Stream.ReadLibrary(${library})` ``. */
  bind: (
    bind: BunnyBindings.BindHost,
    library: VideoLibrary,
  ) => (data: BunnyBindings.HostBinding) => Effect.Effect<void>;
  makeClient: (library: BoundLibrary) => Client;
}) =>
  Effect.gen(function* () {
    const bind = yield* BunnyBindings.Bind;
    const runtime = yield* CurrentRuntimeContext;
    const credentials = yield* BunnyBindings.libraryCredentials;

    return Effect.fn(function* (library: VideoLibrary) {
      const env = libraryEnv(library.LogicalId, options.access);
      const key = options.access === "read" ? library.readOnlyApiKey : library.apiKey;
      // What the host's env holds, read on the first call.
      const bound = <T>(name: string, what: string) =>
        runtime === undefined
          ? unbound(library, what)
          : Effect.flatMap(runtime.get<T>(name), (value) =>
              value === undefined ? unbound(library, what) : Effect.succeed(value),
            );
      let access: {
        libraryId: Effect.Effect<number>;
        apiKey: Effect.Effect<Redacted.Redacted<string>>;
      } = {
        // An env var may hand the id back as text.
        libraryId: Effect.map(bound<number | string>(env.id, "id"), Number),
        apiKey: bound<Redacted.Redacted<string>>(env.key, "API key"),
      };
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* options.bind(
          bind,
          library,
        )({ env: { [env.id]: library.libraryId, [env.key]: key } });
        const host = yield* Binding.Host;
        if (host === undefined && runtime !== undefined) {
          // No host to bind (a deploy-time Action): the Action captures the
          // library's attributes instead.
          const libraryId = yield* library.libraryId;
          const apiKey = yield* key;
          access = { libraryId, apiKey };
        }
      }
      const libraryId = yield* Effect.cached(access.libraryId);
      const apiKey = yield* Effect.cached(access.apiKey);
      const layer = credentials(apiKey);
      const boundLibrary: BoundLibrary = {
        libraryId,
        credentials: layer,
        // `input` is `I` without the member the library supplies.
        call: <I extends { libraryId: number }, A, E>(
          operation: (input: I) => Effect.Effect<A, E, StreamContext>,
          input: Omit<I, "libraryId">,
        ) =>
          Effect.flatMap(libraryId, (libraryId) =>
            operation({ ...input, libraryId } as I).pipe(Effect.provide(layer)),
          ),
        items: <I extends { libraryId: number }, A, E>(
          operation: (input: I) => Stream.Stream<A, E, StreamContext>,
          input: Omit<I, "libraryId">,
        ) =>
          Stream.unwrap(
            Effect.map(libraryId, (libraryId) =>
              operation({ ...input, libraryId } as I).pipe(Stream.provide(layer)),
            ),
          ),
      };
      return options.makeClient(boundLibrary);
    });
  });
