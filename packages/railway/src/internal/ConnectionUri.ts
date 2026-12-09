import { unpackEnvValue } from "alchemy/RuntimeContext";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

const uriText = (value: unknown): string => {
  if (typeof value === "string") return value;
  if (Redacted.isRedacted(value)) {
    const inner = Redacted.value(value);
    return typeof inner === "string" ? inner : "";
  }
  return "";
};

/** A connection URI the host bound at deploy time, `""` when absent. */
export const boundUri = (value: unknown): Config.Config<string> => Config.succeed(uriText(value));

/**
 * A connection URI from the environment, `""` when unset or not a string.
 * Alchemy packs the value it binds, so it is unpacked like any bound value.
 */
export const envUri = (key: string): Config.Config<string> =>
  Config.String(key).pipe(
    Config.map((raw) => uriText(unpackEnvValue<unknown>(raw))),
    Config.withDefault(""),
  );

/**
 * The first non-empty candidate, `Redacted`, resolving them in order. A
 * candidate that can't be read fails with its `ConfigError` rather than
 * falling through to a less specific variable. Fails with `missing()` when
 * every candidate is empty.
 */
export const firstUri = <E>(
  candidates: ReadonlyArray<Config.Config<string>>,
  missing: () => E,
): Effect.Effect<Redacted.Redacted<string>, E | Config.ConfigError> =>
  Effect.gen(function* () {
    for (const candidate of candidates) {
      const value = yield* candidate;
      if (value.length > 0) return Redacted.make(value);
    }
    return yield* Effect.fail(missing());
  });
