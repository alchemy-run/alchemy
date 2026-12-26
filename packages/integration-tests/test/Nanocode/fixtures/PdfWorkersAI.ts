import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
import { AgentSessions } from "@alchemy.run/nanocode/Cloudflare/AgentSessions";
import { PdfPages } from "@alchemy.run/nanocode/Cloudflare/PdfPages";
import { PdfReaderLive, token, WorkersAiPdf } from "./PdfReader.ts";

/**
 * A native workspace Agent on a Workers AI model that takes neither PDFs nor
 * images: PdfPages hands it the text of each page. Llama 4 Scout, which takes
 * images, answered without calling a tool, so it never read the file.
 */
export default AgentSessions(
  "PdfWorkersAI",
  PdfReaderLive,
  {
    main: import.meta.url,
    provider: "effect",
    model: WorkersAiPdf,
    token,
    workspace: true,
    workersDev: true,
    pdfPages: PdfPages("PdfWorkersAIPages"),
  },
  AICloudflare.Model(WorkersAiPdf, {
    model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    parameters: { temperature: 0, maxTokens: 1024 },
  }),
);
