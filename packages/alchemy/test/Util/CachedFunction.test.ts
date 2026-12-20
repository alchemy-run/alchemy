import { describe, expect, it } from "@alchemy.run/test";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { cachedFunction } from "@/Util/cached-function.ts";

describe("cachedFunction", { tags: ["unit", "local"] }, () => {
  it.live("retries the same key after the factory throws synchronously", () =>
    Effect.gen(function* () {
      const defect = new Error("factory threw");
      let calls = 0;
      const cached = yield* cachedFunction((key: string) => {
        if (++calls === 1) throw defect;
        return Effect.succeed(key);
      });

      const first = yield* Effect.exit(cached("key"));
      expect(Exit.isFailure(first) && Cause.squash(first.cause)).toBe(defect);
      expect(yield* cached("key").pipe(Effect.timeout("1 second"))).toBe("key");
      expect(yield* cached("key")).toBe("key");
      expect(calls).toBe(2);
    }),
  );
});
