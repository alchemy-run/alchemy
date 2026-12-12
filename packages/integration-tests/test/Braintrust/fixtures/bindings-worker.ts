import * as Braintrust from "@alchemy.run/braintrust";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { Random } from "alchemy/Random";
import { StackName } from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

export const fixtureName = (prefix: string, stage: string) =>
  `alchemy-test-bt-worker-${prefix}-${stage}`.toLowerCase().replace(/[^a-z0-9-]/g, "-");

export const AccessToken = Random("BraintrustWorkerAccessToken");
export const Project = Effect.gen(function* () {
  const stage = yield* Stage;
  const stackName = yield* StackName;
  return yield* Braintrust.Project("BoundProject", {
    name: fixtureName(`project-${stackName}`, stage),
  });
});
export const Dataset = Effect.gen(function* () {
  const project = yield* Project;
  return yield* Braintrust.Dataset("BoundDataset", {
    project_id: project.id,
    name: "Worker dataset",
  });
});
export const Experiment = Effect.gen(function* () {
  const project = yield* Project;
  return yield* Braintrust.Experiment("BoundExperiment", {
    project_id: project.id,
    name: "Worker experiment",
  });
});
export const Fn = Effect.gen(function* () {
  const project = yield* Project;
  const stage = yield* Stage;
  const stackName = yield* StackName;
  const model = yield* Config.String("BRAINTRUST_TEST_MODEL").pipe(
    Config.withDefault("gpt-4o-mini"),
  );
  return yield* Braintrust.Function("BoundFunction", {
    project_id: project.id,
    name: "Worker function",
    slug: "worker-function",
    function_data: { type: "prompt" },
    prompt_data: {
      prompt: { type: "chat", messages: [{ role: "user", content: "Reply exactly: {{input}}" }] },
      options: {
        model,
        endpoint_name: fixtureName(`ai-${stackName}`, stage),
        params: { temperature: 0, max_tokens: 32 },
      },
    },
  });
});

const capabilities = Layer.mergeAll(
  Braintrust.Datasets.InsertHttp,
  Braintrust.Datasets.FetchHttp,
  Braintrust.Datasets.FeedbackHttp,
  Braintrust.Datasets.SummarizeHttp,
  Braintrust.Datasets.RestoreHttp,
  Braintrust.Datasets.PreviewRestoreHttp,
  Braintrust.Experiments.InsertHttp,
  Braintrust.Experiments.FetchHttp,
  Braintrust.Experiments.FeedbackHttp,
  Braintrust.Experiments.SummarizeHttp,
  Braintrust.Logs.InsertHttp,
  Braintrust.Logs.FetchHttp,
  Braintrust.Logs.FeedbackHttp,
  Braintrust.CrossObject.InsertHttp,
  Braintrust.Functions.InvokeHttp,
  Braintrust.Evals.LaunchHttp,
  Braintrust.Proxy.ChatCompletionsHttp,
  Braintrust.Proxy.CompletionsHttp,
  Braintrust.Proxy.EmbeddingsHttp,
  Braintrust.Proxy.AutoHttp,
);

// Only deployment needs the account ID. The Worker reads the minted key.
const accountId = globalThis.__ALCHEMY_RUNTIME__
  ? undefined
  : process.env.BRAINTRUST_TEST_SERVICE_ACCOUNT_ID;
const bindings = accountId
  ? capabilities.pipe(
      Layer.provide(
        Braintrust.runtimeCredentials({ serviceAccountId: accountId, expiresInSeconds: 600 }),
      ),
    )
  : capabilities;

/** All calls run inside a real Worker; only the ephemeral access token leaves the stack. */
export default class BraintrustBindingWorker extends Cloudflare.Worker<BraintrustBindingWorker>()(
  "BraintrustBindingWorker",
  { main: import.meta.url, workersDev: true },
  Effect.gen(function* () {
    const project = yield* Project;
    const dataset = yield* Dataset;
    const experiment = yield* Experiment;
    const fn = yield* Fn;
    const token = yield* AccessToken;
    const readToken = yield* token.text;
    const readProjectId = yield* project.id.asEffect();
    const readFunctionId = yield* fn.id.asEffect();
    const stage = yield* Stage;
    const stackName = yield* StackName;
    const endpointName = fixtureName(`ai-${stackName}`, stage);
    const model = yield* Config.String("BRAINTRUST_TEST_MODEL").pipe(
      Config.withDefault("gpt-4o-mini"),
    );
    const embeddingModel = yield* Config.String("BRAINTRUST_TEST_EMBEDDING_MODEL").pipe(
      Config.withDefault(model),
    );
    const completionModel = yield* Config.String("BRAINTRUST_TEST_COMPLETION_MODEL").pipe(
      Config.withDefault(model),
    );

    const insertDs = yield* Braintrust.Datasets.Insert(dataset);
    const fetchDs = yield* Braintrust.Datasets.Fetch(dataset);
    const feedbackDs = yield* Braintrust.Datasets.Feedback(dataset);
    const summarizeDs = yield* Braintrust.Datasets.Summarize(dataset);
    const restoreDs = yield* Braintrust.Datasets.Restore(dataset);
    const previewDs = yield* Braintrust.Datasets.PreviewRestore(dataset);
    const insertExp = yield* Braintrust.Experiments.Insert(experiment);
    const fetchExp = yield* Braintrust.Experiments.Fetch(experiment);
    const feedbackExp = yield* Braintrust.Experiments.Feedback(experiment);
    const summarizeExp = yield* Braintrust.Experiments.Summarize(experiment);
    const insertLogs = yield* Braintrust.Logs.Insert(project);
    const fetchLogs = yield* Braintrust.Logs.Fetch(project);
    const feedbackLogs = yield* Braintrust.Logs.Feedback(project);
    const crossInsert = yield* Braintrust.CrossObject.Insert();
    const invoke = yield* Braintrust.Functions.Invoke(fn);
    const launch = yield* Braintrust.Evals.Launch(project);
    const chat = yield* Braintrust.Proxy.ChatCompletions();
    const completion = yield* Braintrust.Proxy.Completions();
    const embeddings = yield* Braintrust.Proxy.Embeddings();
    const auto = yield* Braintrust.Proxy.Auto();

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const secret = yield* readToken;
        const value = Redacted.isRedacted(secret) ? Redacted.value(secret) : secret;
        if (request.headers.authorization !== `Bearer ${value}`) {
          return HttpServerResponse.empty({ status: 401 });
        }
        const url = new URL(request.url, "https://worker.invalid");
        const version = url.searchParams.get("version") ?? "";
        let result: unknown;
        switch (url.pathname) {
          case "/ready":
            // Confirm the Braintrust credential binding has reached this edge, too.
            yield* fetchDs({ limit: 1 });
            return yield* HttpServerResponse.json({ ready: true });
          case "/dataset/insert":
            result = yield* insertDs({
              events: [{ id: "worker-dataset-row", input: "2+2", expected: "4" }],
            });
            break;
          case "/dataset/change":
            result = yield* insertDs({
              events: [{ id: "worker-dataset-row", input: "2+2", expected: "5" }],
            });
            break;
          case "/dataset/fetch":
            result = yield* fetchDs({ limit: 10 });
            break;
          case "/dataset/feedback":
            result = yield* feedbackDs({
              feedback: [{ id: "worker-dataset-row", comment: "Verified through deployed Worker" }],
            });
            break;
          case "/dataset/summarize":
            result = yield* summarizeDs({});
            break;
          case "/dataset/preview-restore":
            result = yield* previewDs({ version });
            break;
          case "/dataset/restore":
            result = yield* restoreDs({ version });
            break;
          case "/experiment/insert":
            result = yield* insertExp({
              events: [
                {
                  id: "worker-experiment-row",
                  input: "2+2",
                  output: "4",
                  expected: "4",
                  scores: { exact: 1 },
                },
              ],
            });
            break;
          case "/experiment/fetch":
            result = yield* fetchExp({ limit: 10 });
            break;
          case "/experiment/feedback":
            result = yield* feedbackExp({
              feedback: [
                { id: "worker-experiment-row", scores: { quality: 1 }, comment: "Accurate" },
              ],
            });
            break;
          case "/experiment/summarize":
            result = yield* summarizeExp({});
            break;
          case "/logs/insert":
            result = yield* insertLogs({
              events: [{ id: "worker-log-row", input: "ping", output: "pong" }],
            });
            break;
          case "/logs/fetch":
            result = yield* fetchLogs({ limit: 10 });
            break;
          case "/logs/feedback":
            result = yield* feedbackLogs({
              feedback: [{ id: "worker-log-row", scores: { helpful: 1 } }],
            });
            break;
          case "/cross-object/insert": {
            const projectId = yield* readProjectId;
            const result = yield* crossInsert({
              project_logs: {
                [projectId]: {
                  events: [{ id: "worker-cross-row", input: "cross-ping", output: "cross-pong" }],
                },
              },
            });
            return yield* HttpServerResponse.json(result);
          }
          case "/function/invoke":
            result = yield* invoke({ input: { input: "four" }, endpoint_name: endpointName });
            break;
          case "/eval/launch": {
            const functionId = yield* readFunctionId;
            const result = yield* launch({
              data: { data: [{ input: "four", expected: "four" }] },
              task: { function_id: functionId },
              scores: [],
              experiment_name: "Worker evaluation",
              stream: false,
              timeout: 30_000,
              max_concurrency: 1,
              endpoint_name: endpointName,
            });
            return yield* HttpServerResponse.json(result);
          }
          case "/proxy/chat":
            result = yield* chat({
              endpoint_name: endpointName,
              body: {
                model,
                messages: [{ role: "user", content: "Reply exactly: four" }],
                max_tokens: 4,
                temperature: 0,
              },
            });
            break;
          case "/proxy/completions":
            result = yield* completion({
              endpoint_name: endpointName,
              body: {
                model: completionModel,
                prompt: "Reply exactly: four",
                max_tokens: 4,
                temperature: 0,
              },
            });
            break;
          case "/proxy/embeddings":
            result = yield* embeddings({
              endpoint_name: endpointName,
              body: {
                model: embeddingModel,
                input: "four",
              },
            });
            break;
          case "/proxy/auto":
            result = yield* auto({
              endpoint_name: endpointName,
              body: {
                model,
                messages: [{ role: "user", content: "Reply exactly: four" }],
                max_tokens: 4,
                temperature: 0,
              },
            });
            break;
          default:
            return HttpServerResponse.empty({ status: 404 });
        }
        return yield* HttpServerResponse.json(result);
      }).pipe(
        Effect.catchTag("PaymentRequired", (error) =>
          HttpServerResponse.json({ error: error._tag, message: error.message }, { status: 402 }),
        ),
        Effect.catchTag("AIProviderNotConfigured", (error) =>
          HttpServerResponse.json({ error: error._tag, message: error.message }, { status: 424 }),
        ),
        Effect.catchTag("BadRequest", (error) =>
          HttpServerResponse.json({ error: error._tag, message: error.message }, { status: 400 }),
        ),
        Effect.catchTag("NotFound", (error) =>
          HttpServerResponse.json({ error: error._tag, message: error.message }, { status: 404 }),
        ),
        Effect.catchTag("InternalServerError", (error) =>
          HttpServerResponse.json({ error: error._tag, message: error.message }, { status: 502 }),
        ),
        Effect.catch((error) =>
          HttpServerResponse.json(
            { error: error._tag, message: "Unexpected Braintrust binding failure" },
            { status: 500 },
          ),
        ),
        Effect.orDie,
      ),
    };
  }).pipe(Effect.provide(bindings)),
) {}
