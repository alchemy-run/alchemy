import * as Cloudflare from "@alchemy.run/cloudflare";
import { Api, type Contracts, type Egress } from "@alchemy.run/nanocode";
import { Agent } from "@alchemy.run/nanocode/Cloudflare";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import type * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { report, reportBase64 } from "./fixtures/Pdf.ts";
import PdfAnthropic from "./fixtures/PdfAnthropic.ts";
import PdfOpenAI from "./fixtures/PdfOpenAI.ts";
import { AnthropicPdf, OpenAiPdf, PdfReader, token, WorkersAiPdf } from "./fixtures/PdfReader.ts";
import PdfWorkersAI from "./fixtures/PdfWorkersAI.ts";

// NANOCODE_TEST_PDF_PHASE2=1 runs the cases that wait on Nanocode (nanocode-ts)
// taking a PDF in the prompt or reading one in the workspace. The pinned SDK
// closes a Claude runtime on a PDF prompt image (so the Effect route, which runs
// Claude's backend, too), replaces it with "image content omitted" on Codex, and
// sends it to Pi as an image block. Its Claude host Read and Antigravity
// read_file return a workspace PDF's bytes as text, and Codex view_image fails
// to decode one, so only Pi reads a workspace PDF (fixed in nanocode 0d6a8d14a).
const phase2 = !!process.env.NANOCODE_TEST_PDF_PHASE2;
// NANOCODE_TEST_CODEX_AGENT=1 runs Codex on a deployed Agent. The pinned
// Nanocode (7bd9f4040) sends a Codex request with tools as Responses-Lite with
// `parallel_tool_calls: true`, which the API rejects with HTTP 400 (fixed in
// nanocode#1559). Codex does not mark that rejection final, so a durable
// runner reopens the turn every 30 seconds and it stays "queued".
const codexAgent = !!process.env.NANOCODE_TEST_CODEX_AGENT;

const env = process.env;
const bedrock = env.AWS_BEARER_TOKEN_BEDROCK;
const azure = env.AZURE_OPENAI_API_KEY;
const claudeModel = bedrock
  ? (env.BEDROCK_MODEL ?? "us.anthropic.claude-sonnet-5-5")
  : (env.ANTHROPIC_MODEL ?? "claude-sonnet-5-5");
const codexModel = azure
  ? (env.AZURE_OPENAI_MODEL ?? "gpt-5.4-mini")
  : (env.OPENAI_MODEL ?? "gpt-5.4-mini");
const key = (value: string | undefined) => Redacted.make(value ?? "");

type Mode = "prompt" | "workspace";
interface Row {
  readonly name: string;
  readonly id: string;
  readonly provider: Contracts.ModelProvider;
  readonly model: string;
  /** The credential the row needs, when it is missing here. */
  readonly missing: string | undefined;
  /** Modes that wait on Phase 2. */
  readonly waits: readonly Mode[];
  /** A native Agent's model route; Effect rows deploy their own Agent. */
  readonly egress?: Egress;
  readonly agent?: typeof PdfOpenAI.agent;
}

const rows: readonly Row[] = [
  {
    name: "native Claude",
    id: "PdfClaude",
    provider: "claude",
    model: claudeModel,
    missing: bedrock || env.ANTHROPIC_API_KEY ? undefined : "AWS_BEARER_TOKEN_BEDROCK",
    waits: ["prompt", "workspace"],
    egress: bedrock
      ? { type: "bedrock", region: env.BEDROCK_REGION ?? "us-east-1", apiKey: key(bedrock) }
      : { type: "direct", apiKey: key(env.ANTHROPIC_API_KEY) },
  },
  {
    name: "native Codex with an API key",
    id: "PdfCodex",
    provider: "codex",
    model: codexModel,
    missing: azure || env.OPENAI_API_KEY ? undefined : "AZURE_OPENAI_API_KEY or OPENAI_API_KEY",
    waits: ["prompt", "workspace"],
    egress: azure
      ? {
          type: "azure",
          account: { customSubDomainName: env.AZURE_OPENAI_ACCOUNT },
          deployment: { deploymentName: env.AZURE_OPENAI_DEPLOYMENT ?? "" },
          apiKey: key(azure),
        }
      : { type: "direct", apiKey: key(env.OPENAI_API_KEY) },
  },
  {
    name: "native Antigravity",
    id: "PdfAntigravity",
    provider: "antigravity",
    model: env.GEMINI_MODEL ?? "gemini-3.1-flash-lite",
    missing: env.GEMINI_API_KEY ? undefined : "GEMINI_API_KEY",
    waits: ["workspace"],
    egress: { type: "direct", apiKey: key(env.GEMINI_API_KEY) },
  },
  {
    // Pi takes an OpenAI model on the Responses API, so an Azure deployment serves it.
    name: "native Pi",
    id: "PdfPi",
    provider: "pi",
    model: azure ? codexModel : (env.ANTHROPIC_MODEL ?? "claude-sonnet-5-5"),
    missing:
      azure || env.ANTHROPIC_API_KEY ? undefined : "AZURE_OPENAI_API_KEY or ANTHROPIC_API_KEY",
    waits: ["prompt"],
    egress: azure
      ? {
          type: "azure",
          account: { customSubDomainName: env.AZURE_OPENAI_ACCOUNT },
          deployment: { deploymentName: env.AZURE_OPENAI_DEPLOYMENT ?? "" },
          apiKey: key(azure),
        }
      : { type: "direct", apiKey: key(env.ANTHROPIC_API_KEY) },
  },
  {
    name: "Effect route with OpenAI",
    id: "PdfOpenAI",
    provider: "claude",
    model: OpenAiPdf.modelName,
    missing: azure || env.OPENAI_API_KEY ? undefined : "AZURE_OPENAI_API_KEY or OPENAI_API_KEY",
    waits: ["prompt", "workspace"],
    agent: PdfOpenAI.agent,
  },
  {
    name: "Effect route with Anthropic",
    id: "PdfAnthropic",
    provider: "claude",
    model: AnthropicPdf.modelName,
    missing: bedrock || env.ANTHROPIC_API_KEY ? undefined : "AWS_BEARER_TOKEN_BEDROCK",
    waits: ["prompt", "workspace"],
    agent: PdfAnthropic.agent,
  },
  {
    // Llama 3.3 takes neither PDFs nor images, so PdfPages sends it the text of
    // each page.
    name: "Effect route with a Workers AI model without PDF input",
    id: "PdfWorkersAI",
    provider: "claude",
    model: WorkersAiPdf.modelName,
    missing: undefined,
    waits: ["prompt", "workspace"],
    agent: PdfWorkersAI.agent,
  },
];

const modes = ["prompt", "workspace"] as const;
const skipped = (row: Row, mode: Mode) =>
  !!row.missing ||
  (row.waits.includes(mode) && !phase2) ||
  (row.provider === "codex" && !codexAgent);
const runs = (row: Row) => modes.some((mode) => !skipped(row, mode));

const providers = Cloudflare.providers();
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers });
const stack = Alchemy.Stack(
  "NanocodePdf",
  { providers, state: Cloudflare.state() },
  Effect.gen(function* () {
    const urls: Record<string, Output.Output<string>> = {};
    for (const row of rows) {
      if (!runs(row)) continue;
      const { runner } = row.agent
        ? yield* row.agent
        : yield* Agent(row.id, {
            token,
            provider: row.provider,
            model: row.model,
            egress: row.egress,
            workspace: true,
            workersDev: true,
          });
      urls[row.id] = runner.url.as<string>();
    }
    return urls;
  }),
);
const live = rows.some(runs);
// No `beforeAll.skipIf`: deploy only when a row can run, else hand the skipped tests an empty handle.
const deployed = beforeAll(
  live ? Effect.andThen(destroy(stack), deploy(stack)) : Effect.succeed({}),
  { timeout: 300_000 },
);
afterAll.skipIf(!live || !!process.env.NO_DESTROY)(destroy(stack), { timeout: 300_000 });

const question =
  "What is the revenue on page 1 of the report, and which invoice is overdue on page 2? " +
  "Reply on one line as: revenue; invoice number.";

const ask = Effect.fn(function* (row: Row, session: string, prompt: string, images?: string[]) {
  yield* Api.createTurn({
    session,
    body: {
      provider: row.provider,
      model: row.model,
      request_id: "ask",
      prompt,
      images,
      ...(row.provider === "codex"
        ? { codex_orchestration: "direct" as const }
        : { claude_orchestration: "direct" as const }),
    },
  });
  return yield* Api.getTurn({ session, requestId: "ask" }).pipe(
    Effect.repeat({
      while: ({ status }) => ["queued", "running", "waiting"].includes(status),
      times: 90,
      schedule: Schedule.spaced("1 second"),
    }),
  );
});

describe(
  "PDFs reach every Nanocode model",
  { tags: ["provider:nanocode", "provider:cloudflare", "live"] },
  () => {
    for (const row of rows)
      for (const mode of modes)
        test.skipIf(skipped(row, mode))(
          `${row.name} reads a PDF ${mode === "prompt" ? "attached to the prompt" : "from /workspace/uploads"}`,
          Effect.gen(function* () {
            const urls: Record<string, string> = yield* deployed;
            // A process runner only opens sessions named after its process.
            const session =
              (row.agent ? PdfReader.processName + "/" : "") + row.id.toLowerCase() + "-" + mode;
            const turn = yield* (
              mode === "prompt"
                ? ask(row, session, question, ["data:application/pdf;base64," + reportBase64])
                : Api.uploadFile({ session, name: "report.pdf", replace: true, body: report }).pipe(
                    Effect.flatMap((file) =>
                      ask(
                        row,
                        session,
                        `Read the PDF at ${file.path} with your tools. ${question}`,
                      ),
                    ),
                  )
            ).pipe(Effect.provide(Api.Credentials.fromConfig({ baseUrl: urls[row.id]!, token })));
            const text = JSON.stringify(turn);
            expect(turn.status, text).toBe("completed");
            const reply = turn.ok?.message ?? "";
            expect(reply, text).toMatch(/4[ ,.]?210[ ,.]?000/);
            expect(reply, text).toContain("2026-1187");
          }),
          { timeout: 180_000 },
        );
    // Alchemy cannot hand a Nanocode runner a ChatGPT login: the runner's `plan`
    // payer needs a signed-in user that this repository has no way to supply.
    for (const where of ["attached to the prompt", "from /workspace/uploads"])
      test.skip(`native Codex with a ChatGPT login reads a PDF ${where}`, Effect.void);
  },
);
