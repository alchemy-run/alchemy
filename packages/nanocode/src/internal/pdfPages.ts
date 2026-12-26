import { base64ToBytes } from "alchemy/Util/base64";
import { messageOf } from "alchemy/Util/error";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/** Pages past these get no text or no image. Images cost the model far more than text. */
export const limits = { bytes: 10 * 1024 * 1024, textPages: 100, imagePages: 20, longSide: 1568 };

/** A PDF as page text and, for the first pages, page images (base64 PNG). */
export const PdfPages = Schema.Struct({
  pageCount: Schema.Number,
  pages: Schema.Array(
    Schema.Struct({ text: Schema.String, image: Schema.optional(Schema.String) }),
  ),
});
export type PdfPages = typeof PdfPages.Type;

export class PdfConversionError extends Data.TaggedError("PdfConversionError")<{
  readonly message: string;
}> {}

/** Convert a base64 PDF; with `images`, also render its first pages. */
export type ConvertPdf = (
  data: string,
  images: boolean,
) => Effect.Effect<PdfPages, PdfConversionError>;

const decode = Schema.decodeUnknownEffect(PdfPages);

/** Convert through the PdfPages Worker bound as `fetcher`, read when a PDF arrives. */
export const pdfPagesClient =
  (fetcher: () => { fetch: typeof fetch } | undefined): ConvertPdf =>
  (data, images) =>
    Effect.gen(function* () {
      const bound = fetcher();
      if (!bound)
        return yield* new PdfConversionError({
          message: "no PDF converter is bound to this agent",
        });
      const failed = (cause: unknown) =>
        new PdfConversionError({
          message: messageOf(cause),
        });
      const response = yield* Effect.tryPromise({
        try: () =>
          bound.fetch("https://pdf-pages/" + (images ? "?images=1" : ""), {
            method: "POST",
            body: base64ToBytes(data).slice(),
          }),
        catch: failed,
      });
      const body = yield* Effect.tryPromise({ try: () => response.json(), catch: failed });
      if (!response.ok)
        return yield* new PdfConversionError({
          message: (body as { error?: string }).error ?? "converter returned " + response.status,
        });
      return yield* decode(body).pipe(Effect.mapError(failed));
    });
