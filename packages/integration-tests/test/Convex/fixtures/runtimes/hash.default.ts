import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import { Hash } from "./hash.ts";

export const HashInDefault = Layer.succeed(
  Hash,
  Effect.fn(function* ({ text }) {
    if (text === "") return yield* Effect.fail("Nothing to hash");
    const bytes = yield* Effect.promise(() =>
      crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
    );
    return { digest: Hex.encode(new Uint8Array(bytes)), runtime: "default" };
  }),
);
