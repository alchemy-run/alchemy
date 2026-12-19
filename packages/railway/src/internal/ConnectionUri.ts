import { unwrapRedactedMarker } from "alchemy/RuntimeContext";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

/** A connection URI the host bound at deploy time, `""` when absent. */
export const boundUri = (value: unknown): Config.Config<string> => {
  if (typeof value === "string") return Config.succeed(value);
  if (Redacted.isRedacted(value)) {
    const inner = Redacted.value(value);
    return Config.succeed(typeof inner === "string" ? inner : "");
  }
  return Config.succeed("");
};

/**
 * A connection URI from configuration, `""` when unset. Alchemy binds the
 * URI Redacted, so its marker is unwrapped like any `Config` read of a
 * bound secret.
 */
export const envUri = (key: string): Config.Config<string> =>
  Config.String(key).pipe(Config.map(unwrapRedactedMarker), Config.withDefault(""));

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
