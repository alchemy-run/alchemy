import { pushCode } from "@alchemy.run/convex/internal/push";
import { expect, layer } from "@alchemy.run/test";
import { PlatformServices } from "alchemy/Util/PlatformServices";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Redacted from "effect/Redacted";
import { scratchApp } from "./support.ts";

const started = {
  environmentVariables: {},
  externalDepsId: null,
  componentDefinitionPackages: {},
  appAuth: [],
  analysis: {},
  app: {},
  schemaChange: { allocatedComponentIds: {}, schemaIds: {}, indexDiffs: {} },
};

layer(PlatformServices)("Convex push failures", (it) => {
  for (const scenario of ["wait", "finish", "validation", "refusal", "lost"] as const) {
    it.effect(
      `handles ${scenario} without exposing data or clobbering another writer`,
      () =>
        Effect.gen(function* () {
          const rootDir = yield* scratchApp("failure-" + scenario);
          let undos = 0;
          const http = HttpClient.make((request) => {
            const answer = (body: unknown, status = 200) =>
              Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(body, { status })));
            if (request.url.endsWith("/start_push")) {
              return scenario === "refusal"
                ? answer({ code: "InvalidConfig", message: "bad value 123456" }, 400)
                : answer(started);
            }
            if (request.url.endsWith("/wait_for_schema")) {
              if (scenario === "wait") return answer({ type: "raceDetected" });
              if (scenario === "validation")
                return answer({
                  type: "failed",
                  tableName: "messages",
                  componentPath: "",
                  error: "Value: private-document",
                });
              return answer({ type: "complete" });
            }
            expect(request.url.endsWith("/finish_push")).toBe(true);
            return scenario === "lost"
              ? answer({}, 502)
              : answer({ code: "RaceDetected", message: "concurrent edit" }, 400);
          });
          const failure = yield* pushCode({
            rootDir,
            target: {
              kind: "selfHosted",
              url: "http://127.0.0.1:9",
              adminKey: Redacted.make("test|placeholder"),
            },
            secrets: ["123456"],
            skipLargeIndexesCheck: true,
            allowUnstagingSchema: true,
            undo: Effect.sync(() => {
              undos++;
            }),
          }).pipe(Effect.provideService(HttpClient.HttpClient, http), Effect.flip);
          expect(undos).toBe(scenario === "validation" || scenario === "refusal" ? 1 : 0);
          if (scenario === "validation") {
            expect(failure).toMatchObject({
              _tag: "SchemaValidationFailed",
              tableName: "messages",
            });
            expect(String(failure)).not.toContain("private-document");
          } else if (scenario === "refusal") {
            expect(failure).toMatchObject({ _tag: "CodePushFailed", step: "startPush" });
            expect(String(failure)).toContain("bad value [REDACTED]");
          } else {
            expect(failure._tag).toBe(
              scenario === "lost" ? "PushOutcomeUnknown" : "ConcurrentPush",
            );
          }
        }),
      { tags: ["unit", "provider:convex", "local"] },
    );
  }
});
