import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { MinimumLogLevel } from "effect/References";

/**
 * An environment setting read through `Config`, so a provided
 * `ConfigProvider` (a profile, `.env` files, a test) is honored. `undefined`
 * when it is unset, empty, or can't be read.
 */
export const optionalEnv = (key: string): Effect.Effect<string | undefined> =>
  Config.String(key).pipe(
    Config.option,
    Effect.map((value) => Option.getOrUndefined(value) || undefined),
    Effect.orElseSucceed(() => undefined),
  );

/** `true` when the setting is set to anything but an empty string. */
export const envFlag = (key: string): Effect.Effect<boolean> =>
  Effect.map(optionalEnv(key), (value) => value !== undefined);

/**
 * `MinimumLogLevel` for a deployed runtime: `Debug` when `DEBUG` is set,
 * `Info` otherwise.
 */
export const DebugLogLevel = envFlag("DEBUG").pipe(
  Effect.map((debug) => (debug ? "Debug" : "Info")),
  Layer.effect(MinimumLogLevel),
);
