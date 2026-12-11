import type * as Stream from "effect/Stream";

// ---------------------------------------------------------------------------
// Wire protocol markers and zero-dependency error encoding shared by the
// Worker/Durable Object bridges and `Rpc.ts`. Kept dependency-free so
// non-streaming Workers do not statically pull in `effect/Stream`, HTTP
// codecs, or `Socket`.
// ---------------------------------------------------------------------------

export const StreamTag = "~alchemy/rpc/stream";
export const ErrorTag = "~alchemy/rpc/error";
export const StreamErrorTag = "~alchemy/rpc/stream-error";

export type StreamEncoding = "bytes" | "jsonl";

export type RpcStreamEnvelope = {
  _tag: typeof StreamTag;
  encoding: StreamEncoding;
  body: ReadableStream<Uint8Array>;
};

export type RpcErrorEnvelope = {
  _tag: typeof ErrorTag;
  error: unknown;
};

export type RpcStreamErrorMarker = {
  _tag: typeof StreamErrorTag;
  error: unknown;
};

/**
 * Brand check matching `effect/Stream`'s `TypeId` (`"~effect/Stream"`) without
 * statically importing `effect/Stream` into bridges that may never return a
 * stream.
 */
export const isEffectStream = (value: unknown): value is Stream.Stream<any, any, any> =>
  typeof value === "object" && value !== null && "~effect/Stream" in value;

/**
 * Normalize an error value into a plain, structured-clone-safe object.
 * Tagged errors keep `_tag` and all own enumerable fields.
 * Plain `Error` instances keep `name`, `message`, and `stack`.
 */
export const encodeRpcError = (error: unknown): unknown => {
  if (error === null || error === undefined) return error;
  if (typeof error !== "object") return error;

  const obj = error as Record<string, unknown>;
  if ("_tag" in obj && typeof obj._tag === "string") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(obj)) {
      out[key] = obj[key];
    }
    if (error instanceof Error && !("message" in out)) {
      out.message = (error as Error).message;
    }
    return out;
  }

  if (error instanceof Error) {
    return { name: error.name, message: error.message, stack: error.stack };
  }

  return error;
};
