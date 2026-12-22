import { Worker, type WorkerProps } from "@alchemy.run/cloudflare/Workers/Worker";
import * as Effect from "effect/Effect";

/**
 * Deploy the SDK's private PDF converter for Effect models that cannot read
 * PDFs. Pass it to `AgentSessions` as `pdfPages`. A PDF an MCP tool returns
 * then reaches a model without `pdfs` as the text of each page and,
 * when the model takes `images`, a PNG of each page. Models with `pdfs` still
 * get the PDF itself.
 *
 * The converter runs PDFium compiled to WebAssembly in its own Worker (about
 * 2.5 MB gzipped), reached only through a service binding. It reads PDFs of
 * up to 10 MiB, sends the text of the first 100 pages, and renders the first
 * 20 pages at 1568 pixels on the long side, the largest size Anthropic models
 * take without downscaling. Without it, such a model reads a notice that the
 * PDF was left out.
 *
 * ### Reading PDFs with a model that takes only images
 * **Example:** Workers AI vision model
 * ```typescript
 * import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
 * import { Worker } from "@alchemy.run/cloudflare/Workers/Worker";
 * import { AgentSessions, PdfPages } from "@alchemy.run/nanocode/Cloudflare";
 *
 * export default AgentSessions(
 *   "Reader",
 *   ReaderLive,
 *   {
 *     main: import.meta.url,
 *     provider: "effect",
 *     model: Scout,
 *     token,
 *     // ReaderLive mentions the AI.McpServer whose tools return PDFs.
 *     mcp: { reports: Worker.ref("Reports") },
 *     pdfPages: PdfPages("ReaderPdf"),
 *   },
 *   AICloudflare.Model(Scout, {
 *     model: "@cf/meta/llama-4-scout-17b-16e-instruct",
 *     images: true,
 *   }),
 * );
 * ```
 */
export const PdfPages = Effect.fn("Nanocode.PdfPages")(function* (
  id: string,
  props: Pick<WorkerProps, "compatibility" | "limits" | "observability"> = {},
) {
  return yield* Worker(id, {
    ...props,
    main: import.meta.resolve("@alchemy.run/nanocode/Cloudflare/PdfPagesRunner"),
    workersDev: false,
  });
});
