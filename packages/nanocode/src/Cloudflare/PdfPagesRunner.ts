import { PDFiumLibrary } from "@hyzyla/pdfium";
import module from "@hyzyla/pdfium/pdfium.wasm";
import { bytesToBase64 } from "alchemy/Util/base64";
import { messageOf } from "alchemy/Util/error";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import { limits, PdfConversionError, type PdfPages } from "../internal/pdfPages.ts";

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (bytes: Uint8Array) => {
  let c = 0xffffffff;
  for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type: string, data: Uint8Array) => {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
};

/** An 8-bit RGB PNG of an RGBA bitmap, deflated by the runtime's CompressionStream. */
const png = (width: number, height: number, rgba: Uint8Array) =>
  Effect.gen(function* () {
    const stride = width * 3 + 1;
    const raw = new Uint8Array(height * stride);
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const from = (y * width + x) * 4;
        raw.set(rgba.subarray(from, from + 3), y * stride + 1 + x * 3);
      }
    const deflated = yield* Effect.promise(() =>
      new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate"))).bytes(),
    );
    const header = new Uint8Array(13);
    const view = new DataView(header.buffer);
    view.setUint32(0, width);
    view.setUint32(4, height);
    header.set([8, 2], 8);
    return new Blob([
      new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk("IHDR", header),
      chunk("IDAT", deflated),
      chunk("IEND", new Uint8Array()),
    ]);
  });

const unreadable = (cause: unknown) =>
  new PdfConversionError({
    message: "unreadable PDF: " + messageOf(cause),
  });

const convert = (bytes: Uint8Array, images: boolean) =>
  Effect.gen(function* () {
    const library = yield* Effect.acquireRelease(
      Effect.promise(() =>
        PDFiumLibrary.init({
          instantiateWasm: (imports, done) =>
            void WebAssembly.instantiate(module, imports).then((instance) =>
              done(instance, module),
            ),
        }),
      ),
      (library) => Effect.sync(() => library.destroy()),
    );
    const document = yield* Effect.acquireRelease(
      Effect.tryPromise({ try: () => library.loadDocument(bytes), catch: unreadable }),
      (document) => Effect.sync(() => document.destroy()),
    );
    const pageCount = document.getPageCount();
    const pages: PdfPages["pages"][number][] = [];
    for (let index = 0; index < Math.min(pageCount, limits.textPages); index++) {
      const page = document.getPage(index);
      const text = page.getText();
      if (images && index < limits.imagePages) {
        const { originalWidth, originalHeight } = page.getOriginalSize();
        const bitmap = yield* Effect.tryPromise({
          try: () =>
            page.render({
              scale: limits.longSide / Math.max(originalWidth, originalHeight),
              colorSpace: "RGBA",
            }),
          catch: unreadable,
        });
        const image = yield* png(bitmap.width, bitmap.height, bitmap.data);
        pages.push({ text, image: bytesToBase64(yield* Effect.promise(() => image.bytes())) });
      } else pages.push({ text });
      page.close();
    }
    return { pageCount, pages } satisfies PdfPages;
  }).pipe(Effect.scoped);

const handle = (request: Request) =>
  Effect.gen(function* () {
    if (request.method !== "POST") return Response.json({ error: "POST a PDF" }, { status: 405 });
    const bytes = new Uint8Array(
      yield* HttpServerRequest.fromWeb(request).arrayBuffer.pipe(
        Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(limits.bytes)),
      ),
    );
    const images = new URL(request.url).searchParams.get("images") === "1";
    return yield* convert(bytes, images).pipe(
      Effect.map((pages) => Response.json(pages)),
      Effect.catchTag("PdfConversionError", ({ message }) =>
        Effect.succeed(Response.json({ error: message }, { status: 400 })),
      ),
    );
  }).pipe(
    Effect.catchTag("HttpServerError", ({ message, reason }) =>
      Effect.succeed(
        reason._tag === "RequestParseError" && reason.reason === "BodyTooLarge"
          ? Response.json(
              { error: "PDF is larger than " + limits.bytes + " bytes" },
              { status: 413 },
            )
          : Response.json({ error: message }, { status: 400 }),
      ),
    ),
  );

/** Turns a PDF into page text and page PNGs for models that cannot read PDFs. */
export default {
  fetch: (request: Request) => Effect.runPromise(handle(request)),
};
