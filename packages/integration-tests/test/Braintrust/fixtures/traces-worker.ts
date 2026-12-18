import * as Braintrust from "@alchemy.run/braintrust";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Output from "alchemy/Output";
import { Random } from "alchemy/Random";
import { StackName } from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import type { TraceData } from "effect/observability/OtlpTracer";
import * as Redacted from "effect/Redacted";
import { fixtureName } from "./bindings-worker.ts";

export const AccessToken = Random("BraintrustTracesAccessToken");

export const TraceProject = Effect.gen(function* () {
  const stage = yield* Stage;
  const stackName = yield* StackName;
  return yield* Braintrust.Project("TraceProject", {
    name: fixtureName(`traces-${stackName}`, stage),
  });
});

export const TracePrompt = Effect.gen(function* () {
  const project = yield* TraceProject;
  return yield* Braintrust.Prompt("TracePrompt", {
    project_id: project.id,
    name: "Trace prompt",
    slug: "trace-prompt",
    prompt_data: {
      prompt: { type: "chat", messages: [{ role: "system", content: "Answer briefly." }] },
    },
  });
});

export const TraceParameters = Effect.gen(function* () {
  const project = yield* TraceProject;
  return yield* Braintrust.Function("TraceParameters", {
    project_id: project.id,
    name: "Trace parameters",
    slug: "trace-parameters",
    function_type: "parameters",
    function_data: {
      type: "parameters",
      data: { temperature: 0.2 },
      __schema: { type: "object", properties: { temperature: { type: "number" } } },
    },
  });
});

export const WRITER_BINDING = "BRAINTRUST_TRACE_WRITER";
export const READER_BINDING = "BRAINTRUST_PROMPT_READER";

// Each group binds its own secret. Only deployment reads the key; inside the
// Worker the policy only names the binding to read.
const credentials = (apiKeyBinding: string) => {
  if (globalThis.__ALCHEMY_RUNTIME__) {
    return Braintrust.runtimeCredentials({ apiKey: Redacted.make(""), apiKeyBinding });
  }
  const serviceAccountId = process.env.BRAINTRUST_TEST_SERVICE_ACCOUNT_ID;
  return serviceAccountId
    ? Braintrust.runtimeCredentials({ serviceAccountId, expiresInSeconds: 600, apiKeyBinding })
    : Braintrust.runtimeCredentials({
        apiKey: Redacted.make(process.env.BRAINTRUST_RUNTIME_API_KEY ?? ""),
        apiKeyBinding,
      });
};

const bindings = Layer.mergeAll(
  Braintrust.Traces.WriteHttp.pipe(
    Layer.provide(credentials(WRITER_BINDING)),
    Layer.provide(Braintrust.transport({ timeout: "20 seconds" })),
  ),
  Layer.mergeAll(Braintrust.Prompts.ReadHttp, Braintrust.Parameters.ReadHttp).pipe(
    Layer.provide(credentials(READER_BINDING)),
  ),
);

const hex = (bytes: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");

const span = (traceId: string, spanId: string, name: string) => {
  const start = BigInt(Date.now()) * 1_000_000n;
  return {
    traceId,
    spanId,
    parentSpanId: undefined,
    name,
    kind: 1,
    startTimeUnixNano: String(start),
    endTimeUnixNano: String(start + 1_000_000n),
    attributes: [{ key: "alchemy.test", value: { stringValue: "traces" } }],
    droppedAttributesCount: 0,
    events: [],
    droppedEventsCount: 0,
    status: { code: 1 as const },
    links: [],
    droppedLinksCount: 0,
  };
};

const batch = (spans: ReadonlyArray<ReturnType<typeof span>>): TraceData => ({
  resourceSpans: [
    {
      resource: { attributes: [], droppedAttributesCount: 0 },
      scopeSpans: [{ scope: { name: "alchemy-test" }, spans: [...spans] }],
    },
  ],
});

/** Grouped Braintrust bindings on an existing project, driven inside a real Worker. */
export default class BraintrustTracesWorker extends Cloudflare.Worker<BraintrustTracesWorker>()(
  "BraintrustTracesWorker",
  { main: import.meta.url, workersDev: true },
  Effect.gen(function* () {
    const managed = yield* TraceProject;
    const prompt = yield* TracePrompt;
    yield* TraceParameters;
    const token = yield* AccessToken;
    const readToken = yield* token.text;
    const readPromptId = yield* prompt.id.asEffect();

    const project = Braintrust.Project.external(managed.id);
    const traces = yield* Braintrust.Traces.Write(project);
    const prompts = yield* Braintrust.Prompts.Read(project);
    const parameters = yield* Braintrust.Parameters.Read(project);
    // A derived Output binds under a name of its own.
    const readResolved = yield* Output.named(
      Braintrust.Prompts.resolve(project, { prompt_id: prompt.id }).pipe(
        Output.map((resolved) => ({ id: resolved.id, slug: resolved.slug })),
      ),
      "TRACE_PROMPT",
    ).asEffect();

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const secret = yield* readToken;
        const value = Redacted.isRedacted(secret) ? Redacted.value(secret) : secret;
        if (request.headers.authorization !== `Bearer ${value}`) {
          return HttpServerResponse.empty({ status: 401 });
        }
        const url = new URL(request.url, "https://worker.invalid");
        switch (url.pathname) {
          case "/ready":
            yield* parameters.get("trace-parameters");
            return yield* HttpServerResponse.json({ ready: true });
          case "/traces/export": {
            const traceId = hex(16);
            const spanId = hex(8);
            const ack = yield* traces.export(batch([span(traceId, spanId, "alchemy-export")]));
            return yield* HttpServerResponse.json({ ack, traceId, spanId });
          }
          case "/traces/export-partial": {
            const traceId = hex(16);
            const ack = yield* traces.export(
              batch([span(traceId, hex(8), "alchemy-kept"), span(traceId, "", "alchemy-rejected")]),
            );
            return yield* HttpServerResponse.json({ ack });
          }
          case "/traces/insert":
            return yield* HttpServerResponse.json(
              yield* traces.insert({
                events: [{ id: "trace-log-row", input: "ping", output: "pong" }],
              }),
            );
          case "/traces/feedback":
            return yield* HttpServerResponse.json(
              yield* traces.feedback({
                feedback: [{ id: "trace-log-row", scores: { helpful: 1 } }],
              }),
            );
          case "/prompts/get": {
            const found = yield* prompts.get({ prompt_id: yield* readPromptId });
            return yield* HttpServerResponse.json({ id: found.id, slug: found.slug });
          }
          case "/prompts/resolved":
            return yield* HttpServerResponse.json(yield* readResolved);
          case "/parameters/get":
            return yield* HttpServerResponse.json(
              (yield* parameters.get("trace-parameters")) ?? null,
            );
          case "/parameters/missing":
            return yield* HttpServerResponse.json(
              (yield* parameters.get("no-such-parameters")) ?? null,
            );
          default:
            return HttpServerResponse.empty({ status: 404 });
        }
      }).pipe(
        Effect.catch((error) =>
          HttpServerResponse.json(
            { error: error._tag, message: "message" in error ? String(error.message) : "" },
            { status: 500 },
          ),
        ),
        Effect.orDie,
      ),
    };
  }).pipe(Effect.provide(bindings)),
) {}
