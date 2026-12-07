import * as Effect from "effect/Effect";
import { stableValue } from "./stable.ts";

type Input = ArrayBuffer | Uint8Array | string;

const encoder = new TextEncoder();
const HEX: ReadonlyArray<string> = Array.from({ length: 256 }, (_, i) =>
  i.toString(16).padStart(2, "0"),
);

type SyncHasher = (input: Input) => string;

const resolveSyncHasher = (): SyncHasher | undefined => {
  const bun = (
    globalThis as {
      readonly Bun?: {
        readonly CryptoHasher?: new (alg: string) => {
          update(data: Input): { digest(encoding: "hex"): string };
        };
      };
    }
  ).Bun;
  if (typeof bun?.CryptoHasher === "function") {
    const CryptoHasher = bun.CryptoHasher;
    return (input) => new CryptoHasher("sha256").update(input).digest("hex");
  }
  const getBuiltinModule = (
    globalThis as {
      readonly process?: {
        readonly getBuiltinModule?: (id: string) => {
          readonly createHash?: (alg: string) => {
            update(data: Uint8Array | string): { digest(encoding: "hex"): string };
          };
        };
      };
    }
  ).process?.getBuiltinModule;
  const createHash =
    typeof getBuiltinModule === "function"
      ? getBuiltinModule("node:crypto")?.createHash
      : undefined;
  if (typeof createHash === "function") {
    return (input) =>
      createHash("sha256")
        .update(input instanceof ArrayBuffer ? new Uint8Array(input) : input)
        .digest("hex");
  }
  return undefined;
};

const syncSha256 = resolveSyncHasher();

export const sha256 = (input: Input): Effect.Effect<string> =>
  syncSha256 !== undefined
    ? Effect.sync(() => syncSha256(input))
    : Effect.promise(async () => {
        const digest = await crypto.subtle.digest("SHA-256", toArrayBuffer(input));
        const bytes = new Uint8Array(digest);
        let hex = "";
        for (let i = 0; i < bytes.length; i++) hex += HEX[bytes[i]!]!;
        return hex;
      });

export const sha256Object = (input: object): Effect.Effect<string> =>
  syncSha256 !== undefined
    ? Effect.sync(() => syncSha256(JSON.stringify(stableValue(input))))
    : sha256(JSON.stringify(stableValue(input)));

/**
 * Stable sha256 hex digest of a resolved Task input. Unlike
 * {@link sha256Object} this does not stabilize key ordering — it hashes the
 * raw `JSON.stringify(input ?? null)` so identical inputs map to identical
 * hashes for caching/equality checks.
 */
export const hashInput = (input: unknown): Effect.Effect<string> =>
  sha256(JSON.stringify(input ?? null));

const toArrayBuffer = (input: Input) => {
  if (input instanceof ArrayBuffer) {
    return input;
  }
  if (typeof input === "string") {
    return encoder.encode(input);
  }
  return input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength) as ArrayBuffer;
};
