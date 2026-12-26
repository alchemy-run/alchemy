import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Effectable from "effect/Effectable";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import type { PropsInput } from "./Input.ts";
import * as Output from "./Output.ts";
import * as Provider from "./Provider.ts";
import { Resource } from "./Resource.ts";

export interface RandomProps {
  /**
   * Number of random bytes to generate before hex encoding.
   * @default 32
   */
  bytes?: number;
  /**
   * An existing secret to adopt instead of generating one, usually
   * `Config.Redacted("EXISTING_KEY")`. It is read only when nothing is stored
   * yet, so the variable can be removed after the first deploy, and changing
   * it later doesn't rotate the secret.
   *
   * A required config that is missing fails the first deploy. Wrap it in
   * `Config.option` to generate a value instead.
   * @default a generated value
   */
  initial?: Redacted.Redacted<string> | Option.Option<Redacted.Redacted<string>>;
}

export type Random = Resource<
  "Alchemy.Random",
  RandomProps,
  {
    text: Redacted.Redacted<string>;
  }
>;

/**
 * A {@link Random} secret as its `Redacted<string>` value.
 *
 * ```typescript
 * const password = yield* makeRandom("DatabasePassword", { bytes: 16 });
 * ```
 */
export const makeRandom = (id: string, props?: PropsInput<RandomProps>) =>
  Random(id, props).pipe(Effect.map((rand) => rand.text));

const RandomResource = Resource<Random>("Alchemy.Random");

type Initial = NonNullable<RandomProps["initial"]>;

/**
 * Hold `initial` as an Effect until `reconcile` needs it. The engine resolves
 * a `Config` prop on every plan, which would fail once the variable is
 * removed, and saves a resolved prop in state, which would store the secret
 * twice. It passes an Effect through unread and never saves it.
 */
const deferInitial = <P extends PropsInput<RandomProps> | undefined>(props: P): P => {
  const initial: unknown = props?.initial;
  if (initial === undefined) return props;
  return {
    ...props,
    initial: Output.isOutput(initial)
      ? Output.map(initial, Effect.succeed)
      : Config.isConfig(initial)
        ? Effect.suspend(() => initial)
        : Effect.succeed(initial),
  } as P;
};

const construct = (
  id: string,
  props?: PropsInput<RandomProps> | Effect.Effect<PropsInput<RandomProps>>,
) =>
  Effect.isEffect(props)
    ? RandomResource(id, Effect.map(props, deferInitial))
    : RandomResource(id, deferInitial(props));

/**
 * A random secret, generated once and kept in state.
 *
 * Later deploys keep the same value, even if `bytes` or `initial` changes. The
 * value is `Redacted`, so it doesn't print in logs or plans, but the state
 * store holds it, so protect that store.
 *
 * ### Generating a Secret
 * **Example:** Random secret
 * ```typescript
 * const secret = yield* Alchemy.Random("SigningKey", { bytes: 32 });
 * // secret.text: Redacted<string>, hex-encoded
 * ```
 *
 * ### Adopting an Existing Secret
 * **Example:** Keep a key from another deployment
 * ```typescript
 * const key = yield* Alchemy.Random("EncryptionKey", {
 *   initial: Config.Redacted("EXISTING_KEY"),
 * });
 * ```
 *
 * **Example:** Generate when there is nothing to adopt
 * ```typescript
 * const password = yield* Alchemy.Random("Password", {
 *   bytes: 16,
 *   initial: Config.option(Config.Redacted("OLD_PASSWORD")),
 * });
 * ```
 *
 * @resource
 */
export const Random = Object.assign(
  construct,
  RandomResource,
  // `yield* Random` resolves to the constructor, as on every resource.
  Effectable.Prototype<Effect.Effect<typeof construct>>({
    label: "Resource<Alchemy.Random>",
    evaluate: () => Effect.succeed(construct),
  }),
) as unknown as typeof RandomResource;

export const RandomProvider = () =>
  Provider.succeed(Random, {
    // The saved value never changes, so neither does the resource.
    diff: ({ output }) => Effect.succeed(output?.text ? ({ action: "noop" } as const) : undefined),
    reconcile: Effect.fn(function* ({ news = {}, output }) {
      // Observe — there is no remote state. The cached `output.text` is
      // the authoritative current value; once minted it is preserved
      // across reconciles to keep the secret stable.
      if (output?.text) {
        return output;
      }

      // Ensure — no observed value: adopt `initial` when it holds one,
      // otherwise mint a fresh secret. The next reconcile will see it in
      // `output` and short-circuit above.
      // `deferInitial` made this an Effect; the prop's type is the caller's.
      const deferred = news.initial as unknown as
        | Effect.Effect<Initial, Config.ConfigError>
        | undefined;
      const initial = deferred ? yield* deferred : undefined;
      const adopted = Option.isOption(initial) ? Option.getOrUndefined(initial) : initial;
      if (adopted !== undefined) {
        return { text: adopted };
      }

      const byteLength = news.bytes ?? 32;
      const bytes = new Uint8Array(byteLength);
      crypto.getRandomValues(bytes);
      return {
        text: Redacted.make(
          Array.from(bytes)
            .map((b) => b.toString(16).padStart(2, "0"))
            .join(""),
        ),
      };
    }),
    delete: () => Effect.void,
    read: ({ output }) => Effect.succeed(output),
    // Non-listable: the value is generated client-side with
    // `crypto.getRandomValues` and lives only in alchemy state. There is no
    // remote service to enumerate, so listing yields nothing.
    list: () => Effect.succeed([]),
  });
