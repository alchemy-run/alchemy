import * as Cloudflare from "@alchemy.run/cloudflare";
import { Api, type Contracts, type Egress } from "@alchemy.run/nanocode";
import { Agent } from "@alchemy.run/nanocode/Cloudflare";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import type * as Output from "alchemy/Output";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schedule from "effect/Schedule";
import {
  anthropicModel,
  azureModel,
  azureRoute,
  bedrockModel,
  bedrockRoute,
  direct,
  geminiModel,
  openaiModel,
} from "./fixtures/LiveModels.ts";
import { report } from "./fixtures/Pdf.ts";
import PdfAnthropic from "./fixtures/PdfAnthropic.ts";
import PdfOpenAI from "./fixtures/PdfOpenAI.ts";
import { AnthropicPdf, OpenAiPdf, PdfReader, token, WorkersAiPdf } from "./fixtures/PdfReader.ts";
import PdfWorkersAI from "./fixtures/PdfWorkersAI.ts";

const env = process.env;
const bedrock = env.AWS_BEARER_TOKEN_BEDROCK;
const azure = env.AZURE_OPENAI_API_KEY;
interface Row {
  readonly name: string;
  readonly id: string;
  readonly provider: Contracts.ModelProvider;
  readonly model: Config.Config<string>;
  /** What the row needs, when it is missing here. */
  readonly missing: string | undefined;
  /** A native Agent's model route; Effect rows deploy their own Agent. */
  readonly egress?: Config.Config<Egress>;
  readonly agent?: typeof PdfOpenAI.agent;
}

const rows: readonly Row[] = [
  {
    name: "native Claude",
    id: "PdfClaude",
    provider: "claude",
    model: bedrock ? bedrockModel : anthropicModel,
    missing: bedrock || env.ANTHROPIC_API_KEY ? undefined : "AWS_BEARER_TOKEN_BEDROCK",
    egress: bedrock ? bedrockRoute : direct("ANTHROPIC_API_KEY"),
  },
  {
    name: "native Codex with an API key",
    id: "PdfCodex",
    provider: "codex",
    model: azure ? azureModel : openaiModel,
    missing: "a Nanocode that sends Codex a file (its codex_input_file)",
    egress: azure ? azureRoute : direct("OPENAI_API_KEY"),
  },
  {
    name: "native Antigravity",
    id: "PdfAntigravity",
    provider: "antigravity",
    model: geminiModel,
    missing: env.GEMINI_API_KEY ? undefined : "GEMINI_API_KEY",
    egress: direct("GEMINI_API_KEY"),
  },
  {
    // Pi takes an OpenAI model on the Responses API, so an Azure deployment serves it.
    name: "native Pi",
    id: "PdfPi",
    provider: "pi",
    model: azure ? azureModel : anthropicModel,
    missing:
      azure || env.ANTHROPIC_API_KEY ? undefined : "AZURE_OPENAI_API_KEY or ANTHROPIC_API_KEY",
    egress: azure ? azureRoute : direct("ANTHROPIC_API_KEY"),
  },
  {
    name: "Effect route with OpenAI",
    id: "PdfOpenAI",
    provider: "claude",
    model: Config.succeed(OpenAiPdf.modelName),
    missing: azure || env.OPENAI_API_KEY ? undefined : "AZURE_OPENAI_API_KEY or OPENAI_API_KEY",
    agent: PdfOpenAI.agent,
  },
  {
    name: "Effect route with Anthropic",
    id: "PdfAnthropic",
    provider: "claude",
    model: Config.succeed(AnthropicPdf.modelName),
    missing: bedrock || env.ANTHROPIC_API_KEY ? undefined : "AWS_BEARER_TOKEN_BEDROCK",
    agent: PdfAnthropic.agent,
  },
  {
    // Llama 3.3 takes neither PDFs nor images, so PdfPages sends it the text of
    // each page.
    name: "Effect route with a Workers AI model without PDF input",
    id: "PdfWorkersAI",
    provider: "claude",
    model: Config.succeed(WorkersAiPdf.modelName),
    missing: undefined,
    agent: PdfWorkersAI.agent,
  },
];

const modes = ["prompt", "workspace"] as const;

const providers = Cloudflare.providers();
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers });
const stack = Alchemy.Stack(
  "NanocodePdf",
  { providers, state: Cloudflare.state() },
  Effect.gen(function* () {
    const urls: Record<string, Output.Output<string>> = {};
    for (const row of rows) {
      if (row.missing) continue;
      const { runner } = row.agent
        ? yield* row.agent
        : yield* Agent(row.id, {
            token,
            provider: row.provider,
            model: yield* row.model,
            egress: row.egress && (yield* row.egress),
            workspace: true,
            workersDev: true,
          });
      urls[row.id] = runner.url.as<string>();
    }
    return urls;
  }),
);
const live = rows.some(({ missing }) => !missing);
// No `beforeAll.skipIf`: deploy only when a row can run, else hand the skipped tests an empty handle.
const deployed = beforeAll(
  live ? Effect.andThen(destroy(stack), deploy(stack)) : Effect.succeed({}),
  { timeout: 300_000 },
);
afterAll.skipIf(!live || !!process.env.NO_DESTROY)(destroy(stack), { timeout: 300_000 });

const question =
  "What is the revenue on page 1 of the report, and which invoice is overdue on page 2? " +
  "Reply on one line as: revenue; invoice number.";

const ask = Effect.fn(function* (
  row: Row,
  baseUrl: string,
  session: string,
  prompt: string,
  files?: string[],
) {
  // The Distilled operation has no `files` yet, so this posts the turn itself.
  const client = yield* HttpClient.HttpClient;
  yield* HttpClientRequest.post(
    baseUrl + "/sessions/" + encodeURIComponent(session) + "/turns",
  ).pipe(
    HttpClientRequest.bearerToken(token),
    HttpClientRequest.bodyJsonUnsafe({
      provider: row.provider,
      model: yield* row.model,
      request_id: "ask",
      prompt,
      files,
      [row.provider === "codex" ? "codex_orchestration" : "claude_orchestration"]: "direct",
    }),
    HttpClient.filterStatusOk(client).execute,
  );
  return yield* Api.getTurn({ session, request_id: "ask" }).pipe(
    Effect.repeat({
      while: ({ status }) => ["queued", "running", "waiting"].includes(status),
      times: 10,
      schedule: Schedule.min([Schedule.exponential("1 second"), Schedule.spaced("7 seconds")]),
    }),
  );
});

describe(
  "PDFs reach every Nanocode model",
  { tags: ["provider:nanocode", "provider:cloudflare", "live"] },
  () => {
    for (const row of rows)
      for (const mode of modes)
        test.skipIf(!!row.missing)(
          `${row.name} reads a PDF ${mode === "prompt" ? "attached to the prompt" : "from /workspace/uploads"}`,
          Effect.gen(function* () {
            const urls: Record<string, string> = yield* deployed;
            // A process runner only opens sessions named after its process.
            const session =
              (row.agent ? PdfReader.processName + "/" : "") + row.id.toLowerCase() + "-" + mode;
            const baseUrl = urls[row.id]!;
            const turn = yield* Effect.gen(function* () {
              const { path } = yield* Api.uploadFile({
                session,
                name: "report.pdf",
                replace: "1",
                body: report,
              });
              return yield* mode === "prompt"
                ? ask(row, baseUrl, session, question, [path])
                : ask(
                    row,
                    baseUrl,
                    session,
                    `Read the PDF at ${path} with your tools. ${question}`,
                  );
            }).pipe(Effect.provide(Api.fromToken({ baseUrl, token })));
            const text = JSON.stringify(turn);
            expect(turn.status, text).toBe("completed");
            const reply = (turn.ok as { message?: string } | null | undefined)?.message ?? "";
            expect(reply, text).toMatch(/4[ ,.]?210[ ,.]?000/);
            expect(reply, text).toContain("2026-1187");
          }),
          { timeout: 120_000 },
        );
  },
);
