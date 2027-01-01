import * as Axiom from "@alchemy.run/axiom";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { Credentials } from "@distilled.cloud/axiom/Credentials";
import * as Drift from "alchemy/Drift";
import * as Provider from "alchemy/Provider";
import { State, type ResourceState } from "alchemy/State";
import * as Effect from "effect/Effect";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

interface StoredToken {
  id: string;
  name: string;
  description?: string;
  expiresAt?: string | null;
  datasetCapabilities: Record<string, Record<string, string[]>>;
  orgCapabilities: Record<string, string[]>;
  apiLastUsed?: string | null;
  ingestLastUsed?: string | null;
}

const tokens = new Map<string, StoredToken>();
let nextId = 0;
const initialTimestampsByName = new Map<
  string,
  Pick<StoredToken, "apiLastUsed" | "ingestLastUsed">
>();

const jsonResponse = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const fakeAxiomHttp = HttpClient.make((request) =>
  Effect.sync(() => {
    const url = new URL(request.url);
    const body = request.body as HttpBody.HttpBody;
    const bodyText = body._tag === "Uint8Array" ? new TextDecoder().decode(body.body) : "";
    const parsed = bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : undefined;

    if (request.method === "POST" && url.pathname === "/v2/tokens") {
      const id = `tok_${++nextId}`;
      const name = String(parsed?.name ?? "");
      const initial = initialTimestampsByName.get(name);
      const stored: StoredToken = {
        id,
        name,
        ...(parsed?.description !== undefined ? { description: String(parsed.description) } : {}),
        datasetCapabilities:
          (parsed?.datasetCapabilities as StoredToken["datasetCapabilities"]) ?? {},
        orgCapabilities: (parsed?.orgCapabilities as StoredToken["orgCapabilities"]) ?? {},
        apiLastUsed: initial?.apiLastUsed ?? null,
        ingestLastUsed: initial?.ingestLastUsed ?? null,
      };
      tokens.set(id, stored);
      return HttpClientResponse.fromWeb(
        request,
        jsonResponse(200, { ...stored, token: `xaat-secret-${id}` }),
      );
    }

    const tokenMatch = url.pathname.match(/^\/v2\/tokens\/([^/]+)$/);
    if (tokenMatch) {
      const id = decodeURIComponent(tokenMatch[1]!);
      if (request.method === "GET") {
        const stored = tokens.get(id);
        if (!stored) {
          return HttpClientResponse.fromWeb(
            request,
            jsonResponse(404, { code: 404, message: "not found" }),
          );
        }
        return HttpClientResponse.fromWeb(request, jsonResponse(200, stored));
      }
      if (request.method === "DELETE") {
        tokens.delete(id);
        return HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }));
      }
    }

    return HttpClientResponse.fromWeb(
      request,
      jsonResponse(404, { code: 404, message: `unhandled ${request.method} ${url.pathname}` }),
    );
  }),
);

const fakeAxiomProviders = Layer.effect(
  Axiom.Providers,
  Provider.collection([Axiom.ApiToken]),
).pipe(
  Layer.provide(Axiom.ApiTokenProvider()),
  Layer.provideMerge(
    Layer.succeed(
      Credentials,
      Effect.succeed({
        apiKey: Redacted.make("xaat-test-admin"),
        apiBaseUrl: "https://api.axiom.test",
      }),
    ),
  ),
  Layer.provideMerge(Layer.succeed(HttpClient.HttpClient, fakeAxiomHttp)),
);

const { test } = Test.make({ providers: fakeAxiomProviders });

describe(
  "Axiom.ApiToken drift detection",
  { tags: ["unit", "provider:axiom", "provider:axiom:apitoken", "local"] },
  () => {
    test.provider("advancing apiLastUsed and ingestLastUsed from undefined is not drift", (stack) =>
      Effect.gen(function* () {
        const deployed = yield* stack.deploy(
          Effect.gen(function* () {
            return yield* Axiom.ApiToken("IngestToken", {
              name: "prod-ingest",
              description: "OTEL ingest",
              datasetCapabilities: { "app-logs": { ingest: ["create"] } },
            });
          }),
        );

        // `stripNulls` drops the initial null timestamps from POST /v2/tokens.
        expect(deployed.apiLastUsed).toBeUndefined();
        expect(deployed.ingestLastUsed).toBeUndefined();

        const stored = tokens.get(deployed.id)!;
        stored.ingestLastUsed = "2026-05-01T12:00:00Z";
        stored.apiLastUsed = "2026-05-01T12:05:00Z";

        const detected = yield* Drift.detect(stack).pipe(Effect.provide(stack.state));
        expect(detected.resources.IngestToken?.action).toBe("unchanged");

        const { plan } = yield* Drift.plan(stack).pipe(Effect.provide(stack.state));
        expect(plan.resources.IngestToken?.action).toBe("noop");
        expect(plan.resources.IngestToken?.drift).toBeUndefined();

        yield* stack.destroy();
      }),
    );

    test.provider(
      "advancing apiLastUsed and ingestLastUsed from explicit null in state is not drift",
      (stack) =>
        Effect.gen(function* () {
          const deployed = yield* stack.deploy(
            Effect.gen(function* () {
              return yield* Axiom.ApiToken("NullTimestampToken", {
                name: "prod-ingest-null",
                description: "OTEL ingest",
                datasetCapabilities: { "app-logs": { ingest: ["create"] } },
              });
            }),
          );

          // Simulate persisted state that explicitly recorded `null` before first use.
          yield* Effect.gen(function* () {
            const state = yield* yield* State;
            const row = (yield* state.get({
              stack: stack.name,
              stage: stack.stage,
              fqn: "NullTimestampToken",
            })) as ResourceState;
            yield* state.set({
              stack: stack.name,
              stage: stack.stage,
              fqn: "NullTimestampToken",
              value: {
                ...row,
                attr: {
                  ...row.attr,
                  apiLastUsed: null,
                  ingestLastUsed: null,
                },
              },
            });
          }).pipe(Effect.provide(stack.state));

          const stored = tokens.get(deployed.id)!;
          stored.ingestLastUsed = "2026-05-01T12:00:00Z";
          stored.apiLastUsed = "2026-05-01T12:05:00Z";

          const detected = yield* Drift.detect(stack).pipe(Effect.provide(stack.state));
          expect(detected.resources.NullTimestampToken?.action).toBe("unchanged");

          const { plan } = yield* Drift.plan(stack).pipe(Effect.provide(stack.state));
          expect(plan.resources.NullTimestampToken?.action).toBe("noop");
          expect(plan.resources.NullTimestampToken?.drift).toBeUndefined();

          yield* stack.destroy();
        }),
    );

    test.provider(
      "advancing apiLastUsed and ingestLastUsed from an older timestamp is not drift",
      (stack) =>
        Effect.gen(function* () {
          initialTimestampsByName.set("prod-used", {
            apiLastUsed: "2026-04-01T00:00:00Z",
            ingestLastUsed: "2026-04-01T00:00:00Z",
          });
          const deployed = yield* stack.deploy(
            Effect.gen(function* () {
              return yield* Axiom.ApiToken("UsedToken", {
                name: "prod-used",
                description: "active token",
                datasetCapabilities: { "app-logs": { ingest: ["create"] } },
              });
            }),
          );

          expect(deployed.apiLastUsed).toBe("2026-04-01T00:00:00Z");
          expect(deployed.ingestLastUsed).toBe("2026-04-01T00:00:00Z");

          const stored = tokens.get(deployed.id)!;
          stored.ingestLastUsed = "2026-05-01T12:00:00Z";
          stored.apiLastUsed = "2026-05-01T12:05:00Z";

          const detected = yield* Drift.detect(stack).pipe(Effect.provide(stack.state));
          expect(detected.resources.UsedToken?.action).toBe("unchanged");

          const { plan } = yield* Drift.plan(stack).pipe(Effect.provide(stack.state));
          expect(plan.resources.UsedToken?.action).toBe("noop");
          expect(plan.resources.UsedToken?.drift).toBeUndefined();

          yield* stack.destroy();
        }),
    );

    test.provider(
      "real configuration changes (name, description, datasetCapabilities) still report drift",
      (stack) =>
        Effect.gen(function* () {
          const deployed = yield* stack.deploy(
            Effect.gen(function* () {
              return yield* Axiom.ApiToken("ConfigToken", {
                name: "prod-config",
                description: "original description",
                datasetCapabilities: { "app-logs": { ingest: ["create"] } },
              });
            }),
          );

          const stored = tokens.get(deployed.id)!;
          stored.ingestLastUsed = "2026-05-01T12:00:00Z";
          stored.apiLastUsed = "2026-05-01T12:05:00Z";

          // 1. Mutate `name`
          stored.name = "prod-config-renamed";
          expect(
            (yield* Drift.detect(stack).pipe(Effect.provide(stack.state))).resources.ConfigToken
              ?.action,
          ).toBe("drifted");
          stored.name = "prod-config";

          // 2. Mutate `description`
          stored.description = "mutated description";
          expect(
            (yield* Drift.detect(stack).pipe(Effect.provide(stack.state))).resources.ConfigToken
              ?.action,
          ).toBe("drifted");
          stored.description = "original description";

          // 3. Mutate `datasetCapabilities`
          stored.datasetCapabilities = {
            "app-logs": { ingest: ["create"], query: ["read"] },
          };
          const detected = yield* Drift.detect(stack).pipe(Effect.provide(stack.state));
          expect(detected.resources.ConfigToken?.action).toBe("drifted");

          const { plan } = yield* Drift.plan(stack).pipe(Effect.provide(stack.state));
          expect(plan.resources.ConfigToken?.action).toBe("update");

          yield* stack.destroy();
        }),
    );

    test.provider("reports missing when GET /v2/tokens/{id} returns NotFound", (stack) =>
      Effect.gen(function* () {
        const deployed = yield* stack.deploy(
          Effect.gen(function* () {
            return yield* Axiom.ApiToken("MissingToken", {
              name: "prod-missing",
              datasetCapabilities: { "app-logs": { ingest: ["create"] } },
            });
          }),
        );

        // Delete out-of-band so GET returns 404 NotFound.
        tokens.delete(deployed.id);

        const detected = yield* Drift.detect(stack).pipe(Effect.provide(stack.state));
        expect(detected.resources.MissingToken?.action).toBe("missing");

        const { plan } = yield* Drift.plan(stack).pipe(Effect.provide(stack.state));
        expect(plan.resources.MissingToken?.action).toBe("create");
        expect(plan.resources.MissingToken?.drift?.missing).toBe(true);

        yield* stack.destroy();
      }),
    );
  },
);
