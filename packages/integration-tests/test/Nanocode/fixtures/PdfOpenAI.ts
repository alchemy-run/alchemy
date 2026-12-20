import * as AIOpenAI from "@alchemy.run/ai/OpenAI";
import { AgentSessions } from "@alchemy.run/nanocode/Cloudflare/AgentSessions";
import * as Layer from "effect/Layer";
import { OpenAiPdf, PdfReaderLive, token } from "./PdfReader.ts";

/** A native workspace Agent whose turns run on OpenAI through the Effect model route. */
export default AgentSessions(
  "PdfOpenAI",
  PdfReaderLive,
  {
    main: import.meta.url,
    provider: "effect",
    model: OpenAiPdf,
    token,
    workspace: true,
    workersDev: true,
  },
  AIOpenAI.Model(OpenAiPdf, { model: "gpt-5.4-mini", images: true, pdfs: true }).pipe(Layer.orDie),
);
