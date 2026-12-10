import * as Braintrust from "@alchemy.run/braintrust";
import { expect } from "@alchemy.run/test";
import * as Output from "alchemy/Output";
import { RuntimeContext, type BaseRuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { logLevel, test, testName } from "./helpers.ts";

const bindingsLayer = Layer.mergeAll(
  Braintrust.Datasets.InsertHttp,
  Braintrust.Datasets.FetchHttp,
  Braintrust.Datasets.FeedbackHttp,
  Braintrust.Datasets.SummarizeHttp,
  Braintrust.Experiments.InsertHttp,
  Braintrust.Experiments.FetchHttp,
  Braintrust.Experiments.FeedbackHttp,
  Braintrust.Experiments.SummarizeHttp,
  Braintrust.Logs.InsertHttp,
  Braintrust.Logs.FetchHttp,
  Braintrust.Logs.FeedbackHttp,
  Braintrust.CrossObject.InsertHttp,
);

const makeTestRuntimeContext = () => {
  const captured: Record<string, Output.Output> = {};
  let resolvedEnv: Record<string, unknown> = {};
  const ctx: BaseRuntimeContext = {
    Type: "TestHost",
    id: "test-host",
    env: {},
    set: (key, output) =>
      Effect.sync(() => {
        captured[key] = output;
        return key;
      }),
    get: <T>(key: string) => Effect.sync(() => resolvedEnv[key] as T | undefined),
  };
  return {
    layer: Layer.succeed(RuntimeContext, ctx),
    captured,
    setResolved: (env: Record<string, unknown>) => {
      resolvedEnv = env;
    },
  };
};

test.provider(
  "Dataset, Experiment, Logs, and CrossObject bindings execute against live Braintrust resources",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const projectName = testName("bind-proj", stack.stage);
      const datasetName = testName("bind-ds", stack.stage);
      const expName = testName("bind-exp", stack.stage);
      const host = makeTestRuntimeContext();

      let handlers!: {
        insertDs: Effect.Success<ReturnType<typeof Braintrust.Datasets.Insert>>;
        fetchDs: Effect.Success<ReturnType<typeof Braintrust.Datasets.Fetch>>;
        feedbackDs: Effect.Success<ReturnType<typeof Braintrust.Datasets.Feedback>>;
        summarizeDs: Effect.Success<ReturnType<typeof Braintrust.Datasets.Summarize>>;
        insertExp: Effect.Success<ReturnType<typeof Braintrust.Experiments.Insert>>;
        fetchExp: Effect.Success<ReturnType<typeof Braintrust.Experiments.Fetch>>;
        feedbackExp: Effect.Success<ReturnType<typeof Braintrust.Experiments.Feedback>>;
        summarizeExp: Effect.Success<ReturnType<typeof Braintrust.Experiments.Summarize>>;
        insertLogs: Effect.Success<ReturnType<typeof Braintrust.Logs.Insert>>;
        fetchLogs: Effect.Success<ReturnType<typeof Braintrust.Logs.Fetch>>;
        feedbackLogs: Effect.Success<ReturnType<typeof Braintrust.Logs.Feedback>>;
        crossInsert: Effect.Success<ReturnType<typeof Braintrust.CrossObject.Insert>>;
      };

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const project = yield* Braintrust.Project("Proj", { name: projectName });
          const dataset = yield* Braintrust.Dataset("Ds", {
            project_id: project.id,
            name: datasetName,
          });
          const experiment = yield* Braintrust.Experiment("Exp", {
            project_id: project.id,
            name: expName,
          });

          handlers = {
            insertDs: yield* Braintrust.Datasets.Insert(dataset),
            fetchDs: yield* Braintrust.Datasets.Fetch(dataset),
            feedbackDs: yield* Braintrust.Datasets.Feedback(dataset),
            summarizeDs: yield* Braintrust.Datasets.Summarize(dataset),
            insertExp: yield* Braintrust.Experiments.Insert(experiment),
            fetchExp: yield* Braintrust.Experiments.Fetch(experiment),
            feedbackExp: yield* Braintrust.Experiments.Feedback(experiment),
            summarizeExp: yield* Braintrust.Experiments.Summarize(experiment),
            insertLogs: yield* Braintrust.Logs.Insert(project),
            fetchLogs: yield* Braintrust.Logs.Fetch(project),
            feedbackLogs: yield* Braintrust.Logs.Feedback(project),
            crossInsert: yield* Braintrust.CrossObject.Insert(),
          };

          return { project, dataset, experiment, env: host.captured };
        }).pipe(Effect.provide(bindingsLayer.pipe(Layer.provideMerge(host.layer)))),
      );

      host.setResolved(deployed.env as Record<string, unknown>);

      // Dataset bindings: Insert, Fetch, Feedback, Summarize
      const dsInsert = yield* handlers
        .insertDs({ events: [{ input: "2+2", expected: "4" }] })
        .pipe(Effect.provide(host.layer));
      expect(dsInsert.row_ids.length).toBe(1);

      yield* handlers
        .feedbackDs({
          feedback: [{ id: dsInsert.row_ids[0]!, comment: "verified golden case" }],
        })
        .pipe(Effect.provide(host.layer));

      const dsFetch = yield* handlers.fetchDs({ limit: 5 }).pipe(Effect.provide(host.layer));
      expect(dsFetch.events.length).toBeGreaterThanOrEqual(1);

      const dsSummary = yield* handlers.summarizeDs({}).pipe(Effect.provide(host.layer));
      expect(dsSummary.dataset_name).toBe(datasetName);

      // Experiment bindings: Insert, Fetch, Feedback, Summarize
      const expInsert = yield* handlers
        .insertExp({ events: [{ input: "2+2", output: "4", expected: "4", scores: { exact: 1 } }] })
        .pipe(Effect.provide(host.layer));
      expect(expInsert.row_ids.length).toBe(1);

      yield* handlers
        .feedbackExp({
          feedback: [{ id: expInsert.row_ids[0]!, scores: { quality: 1 }, comment: "accurate" }],
        })
        .pipe(Effect.provide(host.layer));

      const expFetch = yield* handlers.fetchExp({ limit: 5 }).pipe(Effect.provide(host.layer));
      expect(expFetch.events.length).toBeGreaterThanOrEqual(1);

      const expSummary = yield* handlers.summarizeExp({}).pipe(Effect.provide(host.layer));
      expect(expSummary.experiment_name).toBe(expName);

      // Project Logs bindings: Insert, Fetch, Feedback
      const logsInsert = yield* handlers
        .insertLogs({ events: [{ input: "ping", output: "pong" }] })
        .pipe(Effect.provide(host.layer));
      expect(logsInsert.row_ids.length).toBe(1);

      yield* handlers
        .feedbackLogs({
          feedback: [{ id: logsInsert.row_ids[0]!, scores: { helpful: 1 } }],
        })
        .pipe(Effect.provide(host.layer));

      const logsFetch = yield* handlers.fetchLogs({ limit: 5 }).pipe(Effect.provide(host.layer));
      expect(logsFetch.events.length).toBeGreaterThanOrEqual(1);

      // CrossObject.Insert binding
      const cross = yield* handlers
        .crossInsert({
          project_logs: {
            [deployed.project.id]: {
              events: [{ input: "cross-ping", output: "cross-pong" }],
            },
          },
        })
        .pipe(Effect.provide(host.layer));
      expect(cross.project_logs?.[deployed.project.id]?.row_ids.length).toBe(1);

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: ["provider:braintrust", "provider:braintrust:bindings", "live"],
    timeout: 90_000,
  },
);
