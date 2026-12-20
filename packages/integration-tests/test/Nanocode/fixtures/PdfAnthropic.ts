import * as AIAnthropic from "@alchemy.run/ai/Anthropic";
import { AgentSessions } from "@alchemy.run/nanocode/Cloudflare/AgentSessions";
import * as Layer from "effect/Layer";
import { AnthropicPdf, PdfReaderLive, token } from "./PdfReader.ts";

/** A native workspace Agent whose turns run on Anthropic through the Effect model route. */
export default AgentSessions(
  "PdfAnthropic",
  PdfReaderLive,
  {
    main: import.meta.url,
    provider: "effect",
    model: AnthropicPdf,
    token,
    workspace: true,
    workersDev: true,
  },
  AIAnthropic.Model(AnthropicPdf, { model: "claude-sonnet-5-5", images: true, pdfs: true }).pipe(
    Layer.orDie,
  ),
);
