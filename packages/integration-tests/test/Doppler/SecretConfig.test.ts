import { expect, test } from "@alchemy.run/test";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { toSecretEnv } from "../../../doppler/src/internal/SecretValues.ts";

test.effect(
  "Doppler config accepts plain and redacted SDK values without losing empty strings",
  () =>
    Effect.gen(function* () {
      const secret = "fixture-only value\n零";
      const env = toSecretEnv({
        PLAIN: secret,
        WRAPPED: Redacted.make(secret),
        PLAINEMPTY: "",
        WRAPPEDEMPTY: Redacted.make(""),
        ABSENT: undefined,
      });
      expect(Object.hasOwn(env, "ABSENT")).toBe(false);

      const result = yield* Effect.all({
        plain: Config.String("PLAIN"),
        wrapped: Config.String("WRAPPED"),
        plainEmpty: Config.String("PLAINEMPTY"),
        wrappedEmpty: Config.String("WRAPPEDEMPTY"),
        redacted: Config.Redacted("WRAPPED"),
        absent: Config.String("ABSENT").pipe(Config.option),
      }).pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromEnv({ env, preserveEmptyStrings: true }),
        ),
      );
      expect(result.plain).toBe(secret);
      expect(result.wrapped).toBe(secret);
      expect(result.plainEmpty).toBe("");
      expect(result.wrappedEmpty).toBe("");
      expect(Redacted.value(result.redacted)).toBe(secret);
      expect(String(result.redacted)).not.toContain(secret);
      expect(Option.isNone(result.absent)).toBe(true);
    }),
  { tags: ["unit", "local", "provider:doppler"] },
);
