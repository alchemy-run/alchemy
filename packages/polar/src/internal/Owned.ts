import { stableJson } from "alchemy/Util/stable";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { alchemyMetadataKeys, hasAlchemyMetadata, type PolarMetadata } from "../Metadata.ts";

/**
 * The first object in `items` that this resource owns, or `undefined`:
 * it carries this stack's ownership metadata for logical id `id`, and is
 * either the same instance or a retired one (`isRetired`, an archived
 * object a redeploy restores). A live object of another instance is the
 * old generation of a replacement, which this one must not take over.
 * Stops paging at the first match.
 */
export const findOwned = <A extends { readonly metadata: PolarMetadata }, E, R>(
  items: Stream.Stream<A, E, R>,
  id: string,
  instanceId: string,
  isRetired: (item: A) => boolean = () => false,
) =>
  items.pipe(
    Stream.filterEffect((item) =>
      Effect.map(
        hasAlchemyMetadata(id, item.metadata),
        (owned) =>
          owned && (item.metadata[alchemyMetadataKeys.instance] === instanceId || isRetired(item)),
      ),
    ),
    Stream.runHead,
    Effect.map(Option.getOrUndefined),
  );

/** Every object in `items`, collected; for `list`, which must page fully. */
export const collectAll = <A, E, R>(items: Stream.Stream<A, E, R>) =>
  items.pipe(
    Stream.runCollect,
    Effect.map((all) => Array.from(all)),
  );

/** Compare two JSON-shaped values structurally, ignoring key order. */
export const jsonEqual = (a: unknown, b: unknown): boolean => stableJson(a) === stableJson(b);
