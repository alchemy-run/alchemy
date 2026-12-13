import * as Effect from "effect/Effect";

/** Order-insensitive equality for string lists (events, permissions). */
export const sameStrings = (a: readonly string[], b: readonly string[]): boolean =>
  [...a].sort().join(",") === [...b].sort().join(",");

/**
 * Run an operation that resolves to undefined when the object does not
 * exist in WorkOS (a distilled NotFound), so callers can treat "missing"
 * as data rather than failure.
 */
export const catchNotFound = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- the tag check narrows at runtime; the remaining channel keeps every non-NotFound error
  effect.pipe(
    Effect.catchIf(
      (error: E) => (error as { readonly _tag?: unknown })?._tag === "NotFound",
      () => Effect.undefined,
    ),
  ) as Effect.Effect<A | undefined, Exclude<E, { readonly _tag: "NotFound" }>, R>;

/** One page of a WorkOS cursor-paginated list response. */
export interface WorkosListPage<Item> {
  readonly data?: ReadonlyArray<Item> | undefined;
  readonly list_metadata?: { readonly after?: string | null | undefined } | undefined;
}

/**
 * Fetch every page of a cursor-paginated WorkOS list operation,
 * following after cursors until the API reports no next page.
 */
export const listAll = <Item, E, R>(
  fetchPage: (after: string | undefined) => Effect.Effect<WorkosListPage<Item>, E, R>,
): Effect.Effect<Array<Item>, E, R> =>
  Effect.gen(function* () {
    const items: Array<Item> = [];
    let after: string | undefined;
    for (;;) {
      const page = yield* fetchPage(after);
      items.push(...(page.data ?? []));
      const next = page.list_metadata?.after;
      if (!next) return items;
      after = next;
    }
  });
