/**
 * The Effect clients over workerd's native KV binding, shared by every
 * engine whose Workers run on workerd. An engine supplies the binding's
 * name in `env`; nothing here knows where the namespace lives.
 *
 * @internal
 */
import type * as runtime from "@cloudflare/workers-types";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type { RuntimeContext } from "../../RuntimeContext.ts";

export class NamespaceError extends Data.TaggedError("NamespaceError")<{
  message: string;
  cause: Error;
}> {}

export interface ReadNamespaceClient<Key extends string = string> {
  raw: Effect.Effect<runtime.KVNamespace, never, RuntimeContext>;
  get(
    key: Key,
    options?: Partial<runtime.KVNamespaceGetOptions<undefined>>,
  ): Effect.Effect<string | null, NamespaceError, RuntimeContext>;
  get(key: Key, type: "text"): Effect.Effect<string | null, NamespaceError, RuntimeContext>;
  get<ExpectedValue = unknown>(
    key: Key,
    type: "json",
  ): Effect.Effect<ExpectedValue | null, NamespaceError, RuntimeContext>;
  get(
    key: Key,
    type: "arrayBuffer",
  ): Effect.Effect<ArrayBuffer | null, NamespaceError, RuntimeContext>;
  get(
    key: Key,
    type: "stream",
  ): Effect.Effect<ReadableStream | null, NamespaceError, RuntimeContext>;
  get(
    key: Key,
    options?: runtime.KVNamespaceGetOptions<"text">,
  ): Effect.Effect<string | null, NamespaceError, RuntimeContext>;
  get<ExpectedValue = unknown>(
    key: Key,
    options?: runtime.KVNamespaceGetOptions<"json">,
  ): Effect.Effect<ExpectedValue | null, NamespaceError, RuntimeContext>;
  get(
    key: Key,
    options?: runtime.KVNamespaceGetOptions<"arrayBuffer">,
  ): Effect.Effect<ArrayBuffer | null, NamespaceError, RuntimeContext>;
  get(
    key: Key,
    options?: runtime.KVNamespaceGetOptions<"stream">,
  ): Effect.Effect<ReadableStream | null, NamespaceError, RuntimeContext>;
  get(
    key: Array<Key>,
    type: "text",
  ): Effect.Effect<Map<string, string | null>, NamespaceError, RuntimeContext>;
  get<ExpectedValue = unknown>(
    key: Array<Key>,
    type: "json",
  ): Effect.Effect<Map<string, ExpectedValue | null>, NamespaceError, RuntimeContext>;
  get(
    key: Array<Key>,
    options?: Partial<runtime.KVNamespaceGetOptions<undefined>>,
  ): Effect.Effect<Map<string, string | null>, NamespaceError, RuntimeContext>;
  get(
    key: Array<Key>,
    options?: runtime.KVNamespaceGetOptions<"text">,
  ): Effect.Effect<Map<string, string | null>, NamespaceError, RuntimeContext>;
  get<ExpectedValue = unknown>(
    key: Array<Key>,
    options?: runtime.KVNamespaceGetOptions<"json">,
  ): Effect.Effect<Map<string, ExpectedValue | null>, NamespaceError, RuntimeContext>;
  list<Metadata = unknown>(
    options?: runtime.KVNamespaceListOptions,
  ): Effect.Effect<runtime.KVNamespaceListResult<Metadata, Key>, NamespaceError, RuntimeContext>;
  getWithMetadata<Metadata = unknown>(
    key: Key,
    options?: Partial<runtime.KVNamespaceGetOptions<undefined>>,
  ): Effect.Effect<
    runtime.KVNamespaceGetWithMetadataResult<string, Metadata>,
    NamespaceError,
    RuntimeContext
  >;
  getWithMetadata<Metadata = unknown>(
    key: Key,
    type: "text",
  ): Effect.Effect<
    runtime.KVNamespaceGetWithMetadataResult<string, Metadata>,
    NamespaceError,
    RuntimeContext
  >;
  getWithMetadata<ExpectedValue = unknown, Metadata = unknown>(
    key: Key,
    type: "json",
  ): Effect.Effect<
    runtime.KVNamespaceGetWithMetadataResult<ExpectedValue, Metadata>,
    NamespaceError,
    RuntimeContext
  >;
  getWithMetadata<Metadata = unknown>(
    key: Key,
    type: "arrayBuffer",
  ): Effect.Effect<
    runtime.KVNamespaceGetWithMetadataResult<ArrayBuffer, Metadata>,
    NamespaceError,
    RuntimeContext
  >;
  getWithMetadata<Metadata = unknown>(
    key: Key,
    type: "stream",
  ): Effect.Effect<
    runtime.KVNamespaceGetWithMetadataResult<ReadableStream, Metadata>,
    NamespaceError,
    RuntimeContext
  >;
  getWithMetadata<Metadata = unknown>(
    key: Key,
    options: runtime.KVNamespaceGetOptions<"text">,
  ): Effect.Effect<
    runtime.KVNamespaceGetWithMetadataResult<string, Metadata>,
    NamespaceError,
    RuntimeContext
  >;
  getWithMetadata<ExpectedValue = unknown, Metadata = unknown>(
    key: Key,
    options: runtime.KVNamespaceGetOptions<"json">,
  ): Effect.Effect<
    runtime.KVNamespaceGetWithMetadataResult<ExpectedValue, Metadata>,
    NamespaceError,
    RuntimeContext
  >;
  getWithMetadata<Metadata = unknown>(
    key: Key,
    options: runtime.KVNamespaceGetOptions<"arrayBuffer">,
  ): Effect.Effect<
    runtime.KVNamespaceGetWithMetadataResult<ArrayBuffer, Metadata>,
    NamespaceError,
    RuntimeContext
  >;
  getWithMetadata<Metadata = unknown>(
    key: Key,
    options: runtime.KVNamespaceGetOptions<"stream">,
  ): Effect.Effect<
    runtime.KVNamespaceGetWithMetadataResult<ReadableStream, Metadata>,
    NamespaceError,
    RuntimeContext
  >;
  getWithMetadata<Metadata = unknown>(
    key: Array<Key>,
    type: "text",
  ): Effect.Effect<
    Map<string, runtime.KVNamespaceGetWithMetadataResult<string, Metadata>>,
    NamespaceError,
    RuntimeContext
  >;
  getWithMetadata<ExpectedValue = unknown, Metadata = unknown>(
    key: Array<Key>,
    type: "json",
  ): Effect.Effect<
    Map<string, runtime.KVNamespaceGetWithMetadataResult<ExpectedValue, Metadata>>,
    NamespaceError,
    RuntimeContext
  >;
  getWithMetadata<Metadata = unknown>(
    key: Array<Key>,
    options?: Partial<runtime.KVNamespaceGetOptions<undefined>>,
  ): Effect.Effect<
    Map<string, runtime.KVNamespaceGetWithMetadataResult<string, Metadata>>,
    NamespaceError,
    RuntimeContext
  >;
  getWithMetadata<Metadata = unknown>(
    key: Array<Key>,
    options?: runtime.KVNamespaceGetOptions<"text">,
  ): Effect.Effect<
    Map<string, runtime.KVNamespaceGetWithMetadataResult<string, Metadata>>,
    NamespaceError,
    RuntimeContext
  >;
  getWithMetadata<ExpectedValue = unknown, Metadata = unknown>(
    key: Array<Key>,
    options?: runtime.KVNamespaceGetOptions<"json">,
  ): Effect.Effect<
    Map<string, runtime.KVNamespaceGetWithMetadataResult<ExpectedValue, Metadata>>,
    NamespaceError,
    RuntimeContext
  >;
}

export interface WriteNamespaceClient<Key extends string = string> {
  put(
    key: Key,
    value: string | ArrayBuffer | ArrayBufferView | ReadableStream,
    options?: runtime.KVNamespacePutOptions,
  ): Effect.Effect<void, NamespaceError, RuntimeContext>;
  delete(key: Key): Effect.Effect<void, NamespaceError, RuntimeContext>;
}

export interface ReadWriteNamespaceClient<Key extends string = string>
  extends ReadNamespaceClient<Key>, WriteNamespaceClient<Key> {}

/** Primitives shared by the read and write halves of the binding client. */
export const makeKVNamespaceHelpers = (env: Record<string, any>, name: string) => {
  const raw = Effect.sync(
    // Lazy — the binding is not in `env` until the Worker runs.
    () => (env as Record<string, runtime.KVNamespace>)[name]!,
  );

  const tryPromise = <T>(fn: () => Promise<T>): Effect.Effect<T, NamespaceError> =>
    Effect.tryPromise({
      try: fn,
      catch: (error: any) =>
        new NamespaceError({
          message: error?.message ?? "Unknown error",
          cause: error,
        }),
    });

  const use = <T>(
    fn: (raw: runtime.KVNamespace<string>) => Promise<T>,
  ): Effect.Effect<T, NamespaceError> =>
    raw.pipe(Effect.flatMap((raw) => tryPromise(() => fn(raw))));

  return { raw, use, tryPromise };
};

/** Build the read half of the binding client. */
export const makeReadKVClient = ({
  raw,
  use,
}: ReturnType<typeof makeKVNamespaceHelpers>): ReadNamespaceClient => ({
  raw,
  get: ((...args: Parameters<runtime.KVNamespace["get"]>) =>
    use((raw) => raw.get(...(args as [any, any])))) as any,
  getWithMetadata: ((...args: Parameters<runtime.KVNamespace["getWithMetadata"]>) =>
    use((raw) => raw.getWithMetadata(...(args as [any, any])))) as any,
  list: ((...args: Parameters<runtime.KVNamespace["list"]>) =>
    use((raw) => raw.list(...args))) as any,
});

/** Build the write half of the binding client. */
export const makeWriteKVClient = ({
  use,
}: ReturnType<typeof makeKVNamespaceHelpers>): WriteNamespaceClient => ({
  put: ((...args: Parameters<runtime.KVNamespace["put"]>) => use((raw) => raw.put(...args))) as any,
  delete: ((...args: Parameters<runtime.KVNamespace["delete"]>) =>
    use((raw) => raw.delete(...args))) as any,
});

export const makeReadWriteKVClient = (
  helpers: ReturnType<typeof makeKVNamespaceHelpers>,
): ReadWriteNamespaceClient =>
  ({
    ...makeReadKVClient(helpers),
    ...makeWriteKVClient(helpers),
  }) as ReadWriteNamespaceClient;
