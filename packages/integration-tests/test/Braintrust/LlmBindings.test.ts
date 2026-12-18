import * as Braintrust from "@alchemy.run/braintrust";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as AiSecrets from "@distilled.cloud/braintrust/ai_secrets";
import type * as Evals from "@distilled.cloud/braintrust/evals";
import * as Experiments from "@distilled.cloud/braintrust/experiments";
import * as Workers from "@distilled.cloud/cloudflare/workers";
import { StackName } from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import * as Config from "effect/Config";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import Worker, { AccessToken, Project, fixtureName } from "./fixtures/bindings-worker.ts";
import { logLevel } from "./helpers.ts";

const { test } = Test.make({
  providers: Layer.mergeAll(Braintrust.providers(), Cloudflare.providers()),
});

class WorkerHttpError extends Data.TaggedError("WorkerHttpError")<{
  path: string;
  status: number;
  body: string;
}> {
  get message() {
    return `Worker ${this.path} returned HTTP ${this.status}: ${this.body}`;
  }
}

interface Completion {
  choices: Array<{ message?: { content?: string }; text?: string }>;
}

test.provider.skipIf(!process.env.BRAINTRUST_TEST_UPSTREAM_KEY)(
  "Functions, Proxy, and Evals bindings use a test-owned AI provider from a deployed Worker",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      let experimentId: string | undefined;
      let projectId: string | undefined;
      yield* Effect.gen(function* () {
        const deployed = yield* stack.deploy(
          Effect.gen(function* () {
            const key = yield* Config.Redacted("BRAINTRUST_TEST_UPSTREAM_KEY");
            const provider = yield* Config.String("BRAINTRUST_TEST_UPSTREAM_PROVIDER");
            const metadata = yield* Config.String("BRAINTRUST_TEST_UPSTREAM_METADATA");
            const stackName = yield* StackName;
            const secret = yield* Braintrust.AiSecret("WorkerAiSecret", {
              name: fixtureName(`ai-${stackName}`, stack.stage),
              type: provider,
              secret: key,
              metadata: JSON.parse(metadata),
            });
            const worker = yield* Worker;
            const token = yield* AccessToken;
            const project = yield* Project;
            return { worker, token: token.text, secret, project };
          }),
        );
        projectId = deployed.project.id;
        const call = <A>(path: string) =>
          HttpClient.execute(
            HttpClientRequest.get(`${deployed.worker.url!.replace(/\/+$/, "")}${path}`).pipe(
              HttpClientRequest.setHeader(
                "authorization",
                `Bearer ${Redacted.value(deployed.token)}`,
              ),
            ),
          ).pipe(
            Effect.flatMap((response) =>
              response.status === 200
                ? Effect.map(response.json, (value) => value as A)
                : Effect.flatMap(response.text, (body) =>
                    Effect.fail(new WorkerHttpError({ path, status: response.status, body })),
                  ),
            ),
          );
        yield* call("/ready").pipe(
          Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 8 }),
        );
        const invoked = yield* call<string>("/function/invoke");
        expect(invoked.trim().toLowerCase()).toBe("four");
        const chat = yield* call<Completion>("/proxy/chat");
        expect(chat.choices[0]?.message?.content?.trim().toLowerCase()).toBe("four");
        const auto = yield* call<Completion>("/proxy/auto");
        expect(auto.choices[0]?.message?.content?.trim().toLowerCase()).toBe("four");
        // The configured Azure chat deployment rejects legacy completions with
        // this gateway error (live probe 2026-12-10). A separate deployment is required.
        if (
          process.env.BRAINTRUST_TEST_UPSTREAM_PROVIDER === "azure" &&
          !process.env.BRAINTRUST_TEST_COMPLETION_MODEL
        ) {
          const rejected = yield* call("/proxy/completions").pipe(Effect.result);
          expect(Result.isFailure(rejected)).toBe(true);
          if (Result.isFailure(rejected)) {
            expect(rejected.failure._tag).toBe("WorkerHttpError");
            if (rejected.failure._tag === "WorkerHttpError") {
              expect(rejected.failure.status).toBe(502);
              expect(JSON.parse(rejected.failure.body)).toEqual({
                error: "InternalServerError",
                message: "Braintrust gateway error: internal server error",
              });
            }
          }
        }
        const summary = yield* call<Evals.SummarizeExperimentResponse>("/eval/launch");
        expect(summary).toMatchObject({
          experimentName: "Worker evaluation",
          projectName: deployed.project.name,
        });
        expect(summary.metrics?.errors?.metric).toBe(0);
        const experiments = yield* Experiments.getExperiment({
          project_id: deployed.project.id,
          experiment_name: "Worker evaluation",
        });
        expect(experiments.objects).toHaveLength(1);
        experimentId = experiments.objects[0]!.id;
        const events = yield* Experiments.createExperimentFetch({ experiment_id: experimentId });
        expect(events.events).toContainEqual(expect.objectContaining({ output: "four" }));
        yield* Experiments.deleteExperiment({ experiment_id: experimentId });
        const removedExperimentId = experimentId;
        experimentId = undefined;
        yield* stack.destroy();
        projectId = undefined;
        expect(
          yield* Experiments.getExperimentByExperimentId({
            experiment_id: removedExperimentId,
          }).pipe(
            Effect.as(false),
            Effect.catchTag(["ResourceInaccessible", "NotFound"], () => Effect.succeed(true)),
          ),
        ).toBe(true);
        expect(
          yield* AiSecrets.getAiSecretByAiSecretId({ ai_secret_id: deployed.secret.id }).pipe(
            Effect.as(false),
            Effect.catchTag(["ResourceInaccessible", "NotFound"], () => Effect.succeed(true)),
          ),
        ).toBe(true);
      }).pipe(
        Effect.ensuring(
          Effect.gen(function* () {
            if (projectId) {
              const remaining = yield* Experiments.getExperiment({
                project_id: projectId,
                experiment_name: "Worker evaluation",
              }).pipe(
                Effect.catchTag(["ResourceInaccessible", "NotFound"], () =>
                  Effect.succeed({ objects: [] }),
                ),
              );
              for (const experiment of remaining.objects) {
                yield* Experiments.deleteExperiment({ experiment_id: experiment.id }).pipe(
                  Effect.catchTag(["ResourceInaccessible", "NotFound"], () => Effect.void),
                );
              }
            }
          }).pipe(Effect.ensuring(stack.destroy().pipe(Effect.orDie)), Effect.orDie),
        ),
      );
    }).pipe(logLevel),
  {
    tags: [
      "provider:braintrust",
      "provider:braintrust:bindings",
      "provider:cloudflare:worker",
      "live",
    ],
    timeout: 120_000,
  },
);

const proxyFixture = (metadataKey: string) =>
  Effect.gen(function* () {
    const key = yield* Config.Redacted("BRAINTRUST_TEST_UPSTREAM_KEY");
    const provider = yield* Config.String("BRAINTRUST_TEST_UPSTREAM_PROVIDER");
    const metadata = yield* Config.String(metadataKey);
    const stackName = yield* StackName;
    const stage = yield* Stage;
    const secret = yield* Braintrust.AiSecret("WorkerAiSecret", {
      name: fixtureName(`ai-${stackName}`, stage),
      type: provider,
      secret: key,
      metadata: JSON.parse(metadata),
    });
    const worker = yield* Worker;
    const token = yield* AccessToken;
    return { worker, token: token.text, secret };
  });

const proxyModelTest = <A>(
  name: string,
  path: string,
  modelKey: string,
  metadataKey: string,
  verify: (body: A) => void,
  options: { enabled?: boolean; expectGatewayRejection?: boolean } = {},
) =>
  test.provider.skipIf(
    !process.env.BRAINTRUST_TEST_UPSTREAM_KEY ||
      !process.env[modelKey] ||
      options.enabled === false,
  )(
    name,
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        yield* Effect.gen(function* () {
          const deployed = yield* stack.deploy(proxyFixture(metadataKey));
          const call = (path: string) =>
            HttpClient.execute(
              HttpClientRequest.get(`${deployed.worker.url!.replace(/\/+$/, "")}${path}`).pipe(
                HttpClientRequest.setHeader(
                  "authorization",
                  `Bearer ${Redacted.value(deployed.token)}`,
                ),
              ),
            ).pipe(
              Effect.flatMap((response) =>
                response.status === 200
                  ? response.json
                  : Effect.flatMap(response.text, (body) =>
                      Effect.fail(new WorkerHttpError({ path, status: response.status, body })),
                    ),
              ),
            );
          yield* call("/ready").pipe(
            Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 8 }),
          );
          if (options.expectGatewayRejection) {
            const rejected = yield* call(path).pipe(Effect.result);
            expect(Result.isFailure(rejected)).toBe(true);
            if (Result.isFailure(rejected)) {
              expect(rejected.failure._tag).toBe("WorkerHttpError");
              if (rejected.failure._tag === "WorkerHttpError") {
                expect(rejected.failure.status).toBe(502);
                expect(JSON.parse(rejected.failure.body)).toEqual({
                  error: "InternalServerError",
                  message: "Braintrust gateway error: internal server error",
                });
              }
            }
          } else {
            verify((yield* call(path)) as A);
          }
          yield* stack.destroy();
          expect(
            yield* AiSecrets.getAiSecretByAiSecretId({ ai_secret_id: deployed.secret.id }).pipe(
              Effect.as(false),
              Effect.catchTag(["ResourceInaccessible", "NotFound"], () => Effect.succeed(true)),
            ),
          ).toBe(true);
          expect(
            yield* Workers.getLegacyScriptSettings({
              accountId: deployed.worker.accountId,
              scriptName: deployed.worker.workerName,
            }).pipe(
              Effect.as(false),
              Effect.catchTag("WorkerNotFound", () => Effect.succeed(true)),
            ),
          ).toBe(true);
        }).pipe(Effect.ensuring(stack.destroy().pipe(Effect.orDie)));
      }).pipe(logLevel),
    {
      tags: [
        "provider:braintrust",
        "provider:braintrust:bindings",
        "provider:cloudflare:worker",
        "live",
      ],
      timeout: 120_000,
    },
  );

proxyModelTest<{ data: Array<{ embedding: number[] }> }>(
  "Proxy.Embeddings uses a dedicated embedding deployment from a deployed Worker",
  "/proxy/embeddings",
  "BRAINTRUST_TEST_EMBEDDING_MODEL",
  "BRAINTRUST_TEST_EMBEDDING_METADATA",
  (body) => {
    expect(body.data).toHaveLength(1);
    expect(body.data[0]!.embedding.length).toBeGreaterThan(0);
    expect(body.data[0]!.embedding.every((value) => Number.isFinite(value))).toBe(true);
  },
  { enabled: process.env.BRAINTRUST_TEST_EMBEDDINGS === "1" },
);

// Live Azure embeddings succeed directly but the Braintrust gateway rejects
// all three supported routing variants tested on 2026-12-10. Preserve the typed
// probe; enable the positive lifecycle above once that gateway supports it.
proxyModelTest(
  "Azure Proxy.Embeddings reports the observed typed gateway rejection",
  "/proxy/embeddings",
  "BRAINTRUST_TEST_EMBEDDING_MODEL",
  "BRAINTRUST_TEST_EMBEDDING_METADATA",
  () => {},
  {
    enabled:
      process.env.BRAINTRUST_TEST_UPSTREAM_PROVIDER === "azure" &&
      process.env.BRAINTRUST_TEST_EMBEDDINGS !== "1",
    expectGatewayRejection: true,
  },
);

// Requires a real completion-capable deployment. A chat deployment cannot serve this API.
proxyModelTest<Completion>(
  "Proxy.Completions uses a dedicated legacy completion deployment from a deployed Worker",
  "/proxy/completions",
  "BRAINTRUST_TEST_COMPLETION_MODEL",
  "BRAINTRUST_TEST_COMPLETION_METADATA",
  (body) => expect(body.choices[0]?.text?.trim().toLowerCase()).toBe("four"),
);
