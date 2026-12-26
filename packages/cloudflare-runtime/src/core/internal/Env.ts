import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

/**
 * An environment setting read through `Config`, so a provided
 * `ConfigProvider` is honored. `undefined` when it is unset, empty, or can't
 * be read.
 */
export const optionalEnv = (key: string): Effect.Effect<string | undefined> =>
  Config.String(key).pipe(
    Config.option,
    Effect.map((value) => Option.getOrUndefined(value) || undefined),
    Effect.orElseSucceed(() => undefined),
  );
