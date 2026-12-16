import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import { ProviderLive, WorkflowResource } from "@alchemy.run/cloudflare/Workflows";
import { describe, expect, test } from "@alchemy.run/test";
import { Credentials, apiTokenCredentials } from "@distilled.cloud/cloudflare/Credentials";
import * as Provider from "alchemy/Provider";
import * as Stack from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";

const tags = ["unit", "provider:cloudflare", "provider:cloudflare:workflows", "local"];

const ACCOUNT_ID = "0123456789abcdef0123456789abcdef";

const jsonResponse = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const errorResponse = (status: number, code: number, message: string) =>
  jsonResponse(status, {
    success: false,
    errors: [{ code, message }],
    messages: [],
    result: null,
  });

const makeLayer = (handler: (method: string, url: string) => Response) => {
  const deps = Layer.mergeAll(
    Layer.succeed(
      CloudflareEnvironment,
      Effect.succeed({
        type: "apiToken" as const,
        apiToken: Redacted.make("test-token"),
        accountId: ACCOUNT_ID,
        source: { type: "env" as const },
      }),
    ),
    Layer.succeed(
      Credentials,
      Effect.succeed(apiTokenCredentials({ apiToken: Redacted.make("test-token") })),
    ),
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.sync(() =>
          HttpClientResponse.fromWeb(request, handler(request.method, request.url)),
        ),
      ),
    ),
    Layer.succeed(Stack.Stack, { name: "test-stack" } as Stack.StackSpec),
    Layer.succeed(Stage, "test-stage"),
  );
  return ProviderLive().pipe(Layer.provideMerge(deps));
};

const noopSession = { note: () => Effect.void };

const reconcileInput = {
  id: "MyWorkflow",
  fqn: "MyWorkflow",
  instanceId: "inst-wf",
  news: {
    workflowName: "my-workflow",
    className: "MyWorkflow",
    scriptName: "my-worker",
  },
  olds: undefined,
  output: undefined,
  session: noopSession,
  bindings: [],
};

describe("Workflows ProviderLive.reconcile putWorkflow retries", { tags }, () => {
  test.effect(
    "retries transient WorkflowInternalError (10001) on putWorkflow until Cloudflare accepts the script",
    () => {
      let putAttempts = 0;
      const layer = makeLayer((method) => {
        if (method === "GET") {
          return errorResponse(404, 10200, "workflows.api.error.not_found");
        }
        if (method === "PUT") {
          putAttempts += 1;
          if (putAttempts <= 2) {
            return errorResponse(500, 10001, "workflows.api.error.internal_server");
          }
          return jsonResponse(200, {
            success: true,
            errors: [],
            messages: [],
            result: {
              id: "wf-123",
              name: "my-workflow",
              class_name: "MyWorkflow",
              script_name: "my-worker",
              created_on: "2026-01-01T00:00:00Z",
              modified_on: "2026-01-01T00:00:00Z",
              is_deleted: 0,
              terminator_running: 0,
              triggered_on: "2026-01-01T00:00:00Z",
              version_id: "ver-1",
            },
          });
        }
        throw new Error(`Unexpected ${method} request`);
      });

      return Effect.gen(function* () {
        const provider = yield* Provider.findProvider(WorkflowResource);
        const fiber = yield* provider.reconcile(reconcileInput).pipe(Effect.forkChild);
        yield* TestClock.adjust("1 second");
        const result = yield* Fiber.join(fiber);

        expect(putAttempts).toBe(3);
        expect(result.workflowId).toBe("wf-123");
        expect(result.workflowName).toBe("my-workflow");
        expect(result.className).toBe("MyWorkflow");
        expect(result.scriptName).toBe("my-worker");
        expect(result.accountId).toBe(ACCOUNT_ID);
      }).pipe(Effect.provide(layer));
    },
    { timeout: 5_000 },
  );

  test.effect(
    "does not retry non-transient putWorkflow errors such as InvalidRoute",
    () => {
      let putAttempts = 0;
      const layer = makeLayer((method) => {
        if (method === "GET") {
          return errorResponse(404, 10200, "workflows.api.error.not_found");
        }
        if (method === "PUT") {
          putAttempts += 1;
          return errorResponse(400, 7003, "Could not route");
        }
        throw new Error(`Unexpected ${method} request`);
      });

      return Effect.gen(function* () {
        const provider = yield* Provider.findProvider(WorkflowResource);
        const outcome = yield* Effect.result(provider.reconcile(reconcileInput));

        expect(putAttempts).toBe(1);
        expect(outcome._tag).toBe("Failure");
        if (outcome._tag === "Failure") {
          expect(outcome.failure._tag).toBe("InvalidRoute");
        }
      }).pipe(Effect.provide(layer));
    },
    { timeout: 5_000 },
  );

  test.effect(
    "gives up after the bounded retry budget and surfaces WorkflowInternalError unchanged",
    () => {
      let putAttempts = 0;
      const layer = makeLayer((method) => {
        if (method === "GET") {
          return errorResponse(404, 10200, "workflows.api.error.not_found");
        }
        if (method === "PUT") {
          putAttempts += 1;
          return errorResponse(500, 10001, "workflows.api.error.internal_server");
        }
        throw new Error(`Unexpected ${method} request`);
      });

      return Effect.gen(function* () {
        const provider = yield* Provider.findProvider(WorkflowResource);
        const fiber = yield* Effect.result(provider.reconcile(reconcileInput)).pipe(
          Effect.forkChild,
        );
        yield* TestClock.adjust("30 seconds");
        const outcome = yield* Fiber.join(fiber);

        expect(putAttempts).toBe(9);
        expect(outcome._tag).toBe("Failure");
        if (outcome._tag === "Failure") {
          expect(outcome.failure._tag).toBe("WorkflowInternalError");
        }
      }).pipe(Effect.provide(layer));
    },
    { timeout: 5_000 },
  );
});
