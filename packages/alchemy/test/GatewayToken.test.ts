import { describe, expect, it } from "@alchemy.run/test";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { originOf, originToken } from "@/Gateway/Token.ts";

// A gateway's secret is 32 random bytes in hex; HS256 needs at least 32 bytes of key.
const secret = "the-gateway-secret".padEnd(64, "0");
const guess = "guess".padEnd(64, "0");
const origin = "GitHub.PushRepository(Repo)";

describe("a gateway's token for one origin", { tags: ["unit"] }, () => {
  it.effect("names its origin until it expires", () =>
    Effect.gen(function* () {
      const token = yield* originToken(secret, origin, 2_000_000);
      yield* TestClock.setTime(1_999_000);
      expect(yield* originOf(secret, token)).toBe(origin);
      yield* TestClock.setTime(2_000_000);
      expect(yield* originOf(secret, token)).toBeUndefined();
      yield* TestClock.setTime(9_000_000);
      expect(yield* originOf(secret, token)).toBeUndefined();
    }),
  );

  it.effect("is refused by a gateway that did not make it", () =>
    Effect.gen(function* () {
      const token = yield* originToken(secret, origin, 2_000_000);
      expect(yield* originOf(guess, token)).toBeUndefined();
    }),
  );

  it.effect("is refused once its origin or its expiry is changed", () =>
    Effect.gen(function* () {
      const token = yield* originToken(secret, origin, 2_000_000);
      expect(yield* originOf(secret, token)).toBe(origin);
      const [header, , signature] = token.split(".");
      const later = (yield* originToken(guess, origin, 9_000_000_000)).split(".")[1];
      const other = (yield* originToken(guess, "AWS.S3.GetObject(Bucket)", 2_000_000)).split(
        ".",
      )[1];
      expect(yield* originOf(secret, `${header}.${later}.${signature}`)).toBeUndefined();
      expect(yield* originOf(secret, `${header}.${other}.${signature}`)).toBeUndefined();
    }),
  );

  it.effect("is not the gateway's own secret, nor anything else", () =>
    Effect.gen(function* () {
      // `alg: none`, with the claims a real token carries.
      const unsigned = `${btoa('{"alg":"none"}')}.${btoa(`{"aud":"${origin}","exp":9999999999}`)}.`;
      for (const presented of ["", secret, "a.b.c", "a.b.c.d", unsigned]) {
        expect(yield* originOf(secret, presented)).toBeUndefined();
      }
    }),
  );
});
