import {
  toUploadBindings,
  withoutSecretKeyUploadDebug,
} from "@alchemy.run/cloudflare/Workers/WorkerBinding";
import {
  putWorkerPreviewDeployment,
  putWorkerScript,
} from "@alchemy.run/cloudflare/Workers/WorkerProvider";
import { expect, test } from "@alchemy.run/test";
import { apiTokenCredentials, Credentials } from "@distilled.cloud/cloudflare/Credentials";
import * as workers from "@distilled.cloud/cloudflare/workers";
import { TelemetryDebug } from "@distilled.cloud/core/telemetry-debug";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Logger from "effect/Logger";
import * as Redacted from "effect/Redacted";
import * as References from "effect/References";

test.effect(
  "SDK upload debug omits raw and JWK material without suppressing ordinary calls",
  () =>
    Effect.gen(function* () {
      const raw = "RklYVFVSRV9SQVdfV0lUTkVTUw==";
      const jwk = "RklYVFVSRV9KV0tfV0lUTkVTUw";
      const visible = "ordinary-worker-metadata-fixture";
      const records: Array<string> = [];
      const wire: Array<{ raw: boolean; jwk: boolean; route: string }> = [];
      const client = HttpClient.make((request) =>
        Effect.gen(function* () {
          const part =
            request.body._tag === "FormData" ? request.body.formData.get("metadata") : null;
          const data =
            typeof part === "string" ? part : part ? yield* Effect.promise(() => part.text()) : "";
          wire.push({
            raw: data.includes(raw),
            jwk: data.includes(jwk),
            route: new URL(request.url).pathname,
          });
          return HttpClientResponse.fromWeb(
            request,
            Response.json({
              success: true,
              errors: [],
              messages: [],
              result: new URL(request.url).pathname.includes("/previews/")
                ? {
                    id: "test-preview-deployment",
                    author_email: "",
                    author_id: "fixture",
                    created_on: "2026-01-01T00:00:00Z",
                    number: 1,
                    urls: [],
                  }
                : { id: "test-version" },
            }),
          );
        }),
      );
      const upload = {
        accountId: "account-fixture",
        scriptName: "worker-fixture",
        files: new File(["export default {}"], "worker.mjs", {
          type: "application/javascript+module",
        }),
        metadata: {
          mainModule: "worker.mjs",
          bindings: toUploadBindings([
            {
              name: "RAW",
              type: "secret_key",
              format: "raw",
              algorithm: { name: "HMAC", hash: "SHA-256" },
              usages: ["sign"],
              keyBase64: Redacted.make(raw),
            },
            {
              name: "JWK",
              type: "secret_key",
              format: "jwk",
              algorithm: { name: "HMAC", hash: "SHA-256" },
              usages: ["sign"],
              keyJwk: Redacted.make({ kty: "oct", k: jwk }),
            },
          ]).filter((binding) => binding.type === "secret_key"),
        },
      };
      const exposesKey = () => records.some((text) => text.includes(raw) || text.includes(jwk));
      const preview = {
        accountId: upload.accountId,
        workerId: upload.scriptName,
        previewId: "preview-fixture",
        files: upload.files,
        metadata: { mainModule: upload.metadata.mainModule },
      };
      yield* Effect.gen(function* () {
        // Negative control: the pin's default debug schemas lack secret_key sensitivity.
        yield* workers.updateLegacyScript(upload);
        expect(exposesKey()).toBe(true);
        records.length = 0;

        yield* putWorkerScript({ ...upload, dispatchNamespace: undefined });
        yield* putWorkerScript({ ...upload, dispatchNamespace: "dispatch-fixture" });
        yield* workers
          .createLegacyScriptVersion(upload)
          .pipe(withoutSecretKeyUploadDebug(upload.metadata.bindings));
        const deployment = yield* putWorkerPreviewDeployment(preview, upload.metadata.bindings);
        expect(deployment.id).toBe("test-preview-deployment");
        expect(exposesKey()).toBe(false);
        expect(wire.slice(1, 5).map(({ raw, jwk }) => raw && jwk)).toEqual([
          true,
          true,
          true,
          true,
        ]);
        expect(wire[2]?.route.includes("/dispatch/namespaces/dispatch-fixture/")).toBe(true);
        expect(wire[3]?.route.endsWith("/versions")).toBe(true);
        expect(wire[4]?.route.endsWith("/previews/preview-fixture/deployments")).toBe(true);

        yield* putWorkerScript({
          ...upload,
          dispatchNamespace: undefined,
          metadata: {
            ...upload.metadata,
            bindings: [{ type: "plain_text", name: "ORDINARY", text: visible }],
          },
        });
        expect(records.some((text) => text.includes(visible))).toBe(true);
        expect(exposesKey()).toBe(false);

        records.length = 0;
        yield* putWorkerPreviewDeployment(preview, [
          { type: "plain_text", name: "ORDINARY", text: visible },
        ]);
        expect(records.some((text) => text.includes(visible))).toBe(true);
        expect(exposesKey()).toBe(false);
      }).pipe(
        Effect.provide(TelemetryDebug.layer),
        Effect.provideService(HttpClient.HttpClient, client),
        Effect.provideService(
          Credentials,
          Effect.succeed(apiTokenCredentials({ apiToken: Redacted.make("fixture-token") })),
        ),
        Effect.provideService(References.MinimumLogLevel, "Debug"),
        Effect.provideService(
          Logger.CurrentLoggers,
          new Set([
            Logger.make(({ message }) => {
              records.push(JSON.stringify(message) ?? "");
            }),
          ]),
        ),
      );
    }),
  { tags: ["unit", "local", "provider:cloudflare", "provider:cloudflare:worker"] },
);
