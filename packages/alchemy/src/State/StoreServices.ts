import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

/**
 * The cloud services (environment, credentials, region) in context that the
 * stack's state store resolved for itself, marked by {@link storeServices}.
 */
const StoreServices: Context.Reference<ReadonlySet<unknown>> = Context.Reference(
  "alchemy/State/StoreServices",
  { defaultValue: (): ReadonlySet<unknown> => new Set() },
);

/** A cloud service read lazily: an environment, credentials or a region. */
type CloudService = Effect.Effect<unknown, { readonly _tag: string }>;

/**
 * Mark the services under `tags` that a state store's layer outputs as the
 * store's own.
 *
 * A stack hands everything its state layer outputs to its providers. A
 * provider registered without an environment reads the store's from there
 * (#4411), but a cloud's `providers()` must not take it for one the user
 * provided (#4788): it looks with {@link providedService}, which skips it.
 */
export const storeServices =
  (...tags: ReadonlyArray<Context.Key<any, CloudService>>) =>
  <A, E, R>(layer: Layer.Layer<A, E, R>): Layer.Layer<A, E, R> =>
    layer.pipe(
      Layer.flatMap((context) => {
        const marked = new Set<unknown>();
        const services = new Map(context.mapUnsafe);
        for (const tag of tags) {
          const service: CloudService | undefined = services.get(tag.key);
          if (service === undefined) continue;
          // A copy, so the same layer provided to both the store and the
          // providers is still the user's own to the providers.
          const copy = Effect.suspend(() => service);
          services.set(tag.key, copy);
          marked.add(copy);
        }
        return Layer.succeedContext(
          Context.makeUnsafe<A>(services).pipe(Context.add(StoreServices, marked)),
        );
      }),
    );

/** `Effect.serviceOption`, skipping a service that is only the state store's own. */
export const providedService = Effect.fnUntraced(function* <I, S>(tag: Context.Key<I, S>) {
  const service = yield* Effect.serviceOption(tag);
  const marked = yield* StoreServices;
  return Option.filter(service, (service) => !marked.has(service));
});
