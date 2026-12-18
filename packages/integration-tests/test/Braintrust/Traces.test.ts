import * as Braintrust from "@alchemy.run/braintrust";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Logs from "@distilled.cloud/braintrust/logs";
import * as Projects from "@distilled.cloud/braintrust/projects";
import * as Workers from "@distilled.cloud/cloudflare/workers";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import Worker, {
  AccessToken,
  READER_BINDING,
  TracePrompt,
  TraceProject,
  WRITER_BINDING,
} from "./fixtures/traces-worker.ts";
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

const fixture = Effect.gen(function* () {
  const worker = yield* Worker;
  const project = yield* TraceProject;
  const prompt = yield* TracePrompt;
  const token = yield* AccessToken;
  return { worker, project, prompt, token: token.text };
});

const request = <A>(base: string, token: Redacted.Redacted<string>, path: string) =>
  HttpClient.execute(
    HttpClientRequest.get(`${base.replace(/\/+$/, "")}${path}`).pipe(
      HttpClientRequest.setHeader("authorization", `Bearer ${Redacted.value(token)}`),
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

test.provider(
  "grouped trace, prompt and parameters bindings write and read an external project",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      yield* Effect.gen(function* () {
        const deployed = yield* stack.deploy(fixture);
        // A fresh workers.dev script can answer 404 from an edge it has not reached yet.
        const call = <A>(path: string) =>
          request<A>(deployed.worker.url!, deployed.token, path).pipe(
            Effect.retry({
              while: (error) => error._tag === "WorkerHttpError" && error.status === 404,
              schedule: Schedule.spaced("1 second"),
              times: 8,
            }),
          );
        expect(
          yield* call<{ ready: boolean }>("/ready").pipe(
            Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 8 }),
          ),
        ).toEqual({ ready: true });

        // Each credential group is its own Worker secret.
        const secrets = yield* Workers.listSecrets({
          accountId: deployed.worker.accountId,
          scriptName: deployed.worker.workerName,
        });
        const names = secrets.result.map((secret) => secret.name);
        expect(names).toEqual(expect.arrayContaining([WRITER_BINDING, READER_BINDING]));
        expect(names).not.toContain("BRAINTRUST_API_KEY");

        // The prompt was read at deploy and reached the Worker as a value.
        expect(yield* call("/prompts/resolved")).toEqual({
          id: deployed.prompt.id,
          slug: "trace-prompt",
        });
        expect(yield* call("/prompts/get")).toEqual({
          id: deployed.prompt.id,
          slug: "trace-prompt",
        });
        expect(yield* call("/parameters/get")).toMatchObject({
          data: { temperature: 0.2 },
        });
        expect(yield* call("/parameters/missing")).toBeNull();

        const exported = yield* call<{
          ack: Braintrust.Traces.ExportAcknowledgement;
          spanId: string;
        }>("/traces/export");
        expect(exported.ack).toEqual({ _tag: "Accepted" });
        const partial = yield* call<{ ack: Braintrust.Traces.ExportAcknowledgement }>(
          "/traces/export-partial",
        );
        expect(partial.ack).toMatchObject({ _tag: "Partial", rejectedSpans: 1 });

        expect(yield* call("/traces/insert")).toEqual({ row_ids: ["trace-log-row"] });
        expect(yield* call("/traces/feedback")).toEqual({ status: "success" });

        const logged = yield* Logs.createProjectLogFetch({
          project_id: deployed.project.id,
          limit: 50,
        }).pipe(
          Effect.repeat({
            until: ({ events }) =>
              events.some((event) => event.span_id === exported.spanId) &&
              events.some((event) => event.id === "trace-log-row"),
            schedule: Schedule.spaced("1 second"),
            times: 15,
          }),
        );
        expect(logged.events.map((event) => event.span_id)).toContain(exported.spanId);
        expect(logged.events).toContainEqual(
          expect.objectContaining({ id: "trace-log-row", output: "pong" }),
        );

        yield* stack.destroy();
        expect(
          yield* Projects.getProjectByProjectId({ project_id: deployed.project.id }).pipe(
            Effect.as(false),
            Effect.catchTag(["ResourceInaccessible", "NotFound"], () => Effect.succeed(true)),
          ),
        ).toBe(true);
        expect(
          yield* Workers.listSecrets({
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
      "provider:braintrust:traces",
      "provider:cloudflare:worker",
      "live",
    ],
    timeout: 180_000,
  },
);
