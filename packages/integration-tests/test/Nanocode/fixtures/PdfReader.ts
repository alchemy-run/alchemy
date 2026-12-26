import * as AI from "@alchemy.run/ai";
import * as Redacted from "effect/Redacted";

export const token = Redacted.make(globalThis.__ALCHEMY_RUNTIME__ ? "" : crypto.randomUUID());

export class PdfReader extends AI.Process<PdfReader>()("PdfReader", {}) {}

export const PdfReaderLive = PdfReader.toLayer({
  description: "Answer from the reports you are given.",
})`Answer from the reports you are given, briefly.`;

export class OpenAiPdf extends AI.Model<OpenAiPdf>()("pdf-openai") {}
export class AnthropicPdf extends AI.Model<AnthropicPdf>()("pdf-anthropic") {}
export class WorkersAiPdf extends AI.Model<WorkersAiPdf>()("pdf-workers-ai") {}
