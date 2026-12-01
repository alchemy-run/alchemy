import { describe, expect, it } from "@alchemy.run/test";
import * as Effect from "effect/Effect";
import { originOf, originToken } from "@/Gateway/Token.ts";

const secret = "the-gateway-secret";
const origin = "GitHub.PushRepository(Repo)";

describe("a gateway's token for one origin", { tags: ["unit"] }, () => {
  it.effect("names its origin until it expires", () =>
    Effect.gen(function* () {
      const token = yield* originToken(secret, origin, 2_000_000);
      expect(yield* originOf(secret, token, 1_999_000)).toBe(origin);
      expect(yield* originOf(secret, token, 2_000_000)).toBeUndefined();
      expect(yield* originOf(secret, token, 9_000_000)).toBeUndefined();
    }),
  );

  it.effect("is refused by a gateway that did not make it", () =>
    Effect.gen(function* () {
      const token = yield* originToken(secret, origin, 2_000_000);
      expect(yield* originOf("another-secret", token, 1_000_000)).toBeUndefined();
    }),
  );

  it.effect("is refused once its origin or its expiry is changed", () =>
    Effect.gen(function* () {
      const token = yield* originToken(secret, origin, 2_000_000);
      const [header, , signature] = token.split(".");
      const later = (yield* originToken("guess", origin, 9_000_000_000)).split(".")[1];
      const other = (yield* originToken("guess", "AWS.S3.GetObject(Bucket)", 2_000_000)).split(
        ".",
      )[1];
      expect(yield* originOf(secret, `${header}.${later}.${signature}`, 1_000_000)).toBeUndefined();
      expect(yield* originOf(secret, `${header}.${other}.${signature}`, 1_000_000)).toBeUndefined();
    }),
  );

  it.effect("is not the gateway's own secret, nor anything else", () =>
    Effect.gen(function* () {
      // `alg: none`, with the claims a real token carries.
      const unsigned = `${btoa('{"alg":"none"}')}.${btoa(`{"aud":"${origin}","exp":9999999999}`)}.`;
      for (const presented of ["", secret, "a.b.c", "a.b.c.d", unsigned]) {
        expect(yield* originOf(secret, presented, 1_000_000)).toBeUndefined();
      }
    }),
  );
});
