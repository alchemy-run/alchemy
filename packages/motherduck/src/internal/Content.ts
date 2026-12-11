import type { ReadWindow } from "@distilled.cloud/motherduck/mcp";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";

/** MotherDuck reported more content but no offset to read it from, or the content never ended. */
export class ContentReadIncomplete extends Data.TaggedError("ContentReadIncomplete")<{
  readonly message: string;
}> {}

/**
 * Read a Dive's, Flight's or Guide's whole content. One read returns at
 * most 100,000 characters, so this follows the read window's
 * `next_content_offset` until it is no longer truncated.
 *
 * `read` makes one call at a content offset (`undefined` for the first);
 * `part` picks the content and its read window out of a result. Returns the
 * first result, for its other fields, and the whole content.
 */
export const readAllContent = <A, E, R>(
  read: (contentOffset: number | undefined) => Effect.Effect<A, E, R>,
  part: (page: A) => { content: string; window: ReadWindow | undefined },
): Effect.Effect<{ first: A; content: string }, E | ContentReadIncomplete, R> =>
  Effect.gen(function* () {
    const first = yield* read(undefined);
    let { content, window } = part(first);
    // ponytail: 200 reads cover 20 MB, far above what MotherDuck stores today.
    for (let reads = 1; window?.truncated; reads++) {
      const offset = window.next_content_offset;
      if (offset === undefined || reads >= 200) {
        return yield* new ContentReadIncomplete({
          message: `MotherDuck returned ${content.length} of ${window.total_characters} characters and no way to read the rest`,
        });
      }
      const page = part(yield* read(offset));
      content += page.content;
      window = page.window;
    }
    return { first, content };
  });
