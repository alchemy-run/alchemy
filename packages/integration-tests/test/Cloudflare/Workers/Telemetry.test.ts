import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as workers from "@distilled.cloud/cloudflare/workers";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as pathe from "pathe";
import { stageSuffix } from "../../names.ts";
import { expectUrlContains } from "../Utils/Http.ts";
import type { OtelSink } from "./fixtures/otel-collector-worker.ts";
import OtelCustomWorker from "./fixtures/otel-custom-worker.ts";
import OtelEventFlushWorker from "./fixtures/otel-event-flush-worker.ts";
import OtelRpcCaller from "./fixtures/otel-rpc/caller.ts";
import OtelRpcHostLive, { OtelRpcHost } from "./fixtures/otel-rpc/host.ts";
import OtelTracedWorker from "./fixtures/otel-traced-worker.ts";

const { test } = Test.make({ providers: Cloudflare.providers() });

const collectorMain = pathe.resolve(import.meta.dirname, "fixtures/otel-collector-worker.ts");

// The collector must be reachable *from another Worker*: same-account
// worker-to-worker fetches over workers.dev are blocked (error 1042), so
// the collector gets a deterministic custom hostname on the standing test
// zone instead.
const zoneName = process.env.CLOUDFLARE_TEST_DNS_ZONE_NAME ?? "alchemy-test-2.us";
const collectorHost = `otel-collector-${stageSuffix()}.${zoneName}`;

// The OTLP sink both traced fixtures export to. Declared identically in
// both deploy steps so the second deploy keeps it.
const collectorWorker = () =>
  Cloudflare.Worker("OtelCollector", {
    main: collectorMain,
    env: { SINK: Cloudflare.DurableObject<OtelSink>("OtelSink") },
    domain: collectorHost,
    compatibility: { date: "2024-09-23" },
  });

interface CollectedSpan {
  readonly name: string;
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId?: string | undefined;
  readonly kind?: number | undefined;
}

/**
 * Each span named `name`, with the `depth` spans above it: each ancestor's
 * name, followed by its kind for a server (`2`) or client (`3`) span, or
 * `undefined` past a parent not (yet) collected.
 */
const ancestorsOf = (all: ReadonlyArray<CollectedSpan>, name: string, depth: number) =>
  all
    .filter((span) => span.name === name)
    .map((span) => {
      const chain: Array<string | undefined> = [];
      let current: CollectedSpan | undefined = span;
      for (let i = 0; i < depth; i++) {
        const parentSpanId: string | undefined = current?.parentSpanId;
        current =
          current === undefined
            ? undefined
            : all.find(
                (candidate) =>
                  candidate.traceId === span.traceId && candidate.spanId === parentSpanId,
              );
        chain.push(
          current === undefined
            ? undefined
            : current.kind === 2 || current.kind === 3
              ? `${current.name} ${current.kind}`
              : current.name,
        );
      }
      return chain;
    });

/** The trace spans in the collector's `/collected` dump; other fields are stripped. */
const Collected = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      payload: Schema.Struct({
        resourceSpans: Schema.optional(
          Schema.Array(
            Schema.Struct({
              scopeSpans: Schema.Array(
                Schema.Struct({
                  spans: Schema.Array(
                    Schema.Struct({
                      traceId: Schema.String,
                      spanId: Schema.String,
                      parentSpanId: Schema.optional(Schema.String),
                      name: Schema.String,
                      /** OTLP span kind: 2 server, 3 client. */
                      kind: Schema.optional(Schema.Number),
                    }),
                  ),
                }),
              ),
            }),
          ),
        ),
      }),
    }),
  ),
});

describe(
  "Cloudflare Worker Telemetry",
  { tags: ["provider:cloudflare", "provider:cloudflare:worker", "live"] },
  () => {
    test.provider(
      "OTLP telemetry exports per request (otlp binding + custom Layer)",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          // Deploy the collector first: the traced fixtures resolve
          // `COLLECTOR_URL` from the deployer environment at
          // deploy time, so its URL must exist before they deploy.
          const collector = yield* stack.deploy(
            Effect.gen(function* () {
              return yield* collectorWorker();
            }),
          );
          // Exporters (running inside the traced Workers) push to the custom
          // domain; the test reads back over workers.dev, which is reachable
          // from outside but blocked worker-to-worker (error 1042). With a
          // custom domain attached, `collector.url` is the domain, so derive
          // the workers.dev URL from the account subdomain.
          const { accountId } = yield* yield* CloudflareEnvironment;
          const { subdomain } = yield* workers.getSubdomain({ accountId });
          const collectorUrl = `https://${collectorHost}`;
          const collected = `https://${collector.workerName}.${subdomain}.workers.dev/collected`;

          yield* expectUrlContains(collected, "otel-collector-ok", { timeout: "180 seconds" });

          // The traced fixtures read the collector URL via `Config` at deploy
          // time. The test harness snapshots its ConfigProvider before the
          // test body runs, so layer the just-learned collector URL on top of
          // the current provider for this deploy only.
          const currentConfig = yield* ConfigProvider.ConfigProvider;
          const { traced, custom, flush, rpcCaller } = yield* stack
            .deploy(
              Effect.gen(function* () {
                yield* collectorWorker();
                const traced = yield* OtelTracedWorker;
                const custom = yield* OtelCustomWorker;
                const flush = yield* OtelEventFlushWorker;
                yield* OtelRpcHost.pipe(Effect.provide(OtelRpcHostLive));
                const rpcCaller = yield* OtelRpcCaller;
                return { traced, custom, flush, rpcCaller };
              }),
            )
            .pipe(
              Effect.provideService(
                ConfigProvider.ConfigProvider,
                ConfigProvider.orElse(
                  ConfigProvider.fromUnknown({
                    COLLECTOR_URL: collectorUrl,
                    OTLP_EVENT_FLUSH_URL: `${collectorUrl}/v1/traces`,
                  }),
                  currentConfig,
                ),
              ),
            );
          const tracedUrl = traced.url as string;
          const customUrl = custom.url as string;

          // Wait for the traced workers to serve (fresh workers.dev
          // subdomains can take minutes to start routing), then for the
          // collector's custom domain to be reachable from *inside* a Worker
          // (DNS + edge certificate issuance).
          yield* expectUrlContains(`${tracedUrl}/probe`, '"status":200', {
            timeout: "240 seconds",
            label: "collector reachable from a Worker",
          });

          // Drive one traced request on each worker now that exports can
          // reach the collector.
          yield* expectUrlContains(`${tracedUrl}/work`, "did-work", { timeout: "180 seconds" });
          yield* expectUrlContains(`${customUrl}/work`, "custom-did-work", {
            timeout: "180 seconds",
          });

          // The otlp binding-layer path: the request scope finalizer flushes
          // the OTLP buffers via ctx.waitUntil, so everything the request
          // produced arrives at the collector shortly after the response.
          yield* expectUrlContains(collected, "otel-traced-test", {
            timeout: "120 seconds",
            label: "default-path service.name",
          });
          // HTTP server root span from the HttpMiddleware tracer, named
          // after the request method.
          yield* expectUrlContains(collected, '"name":"GET"');
          // Child span from Effect.fn instrumentation.
          yield* expectUrlContains(collected, "test.child-span");
          // Log record shipped by the OTLP logger.
          yield* expectUrlContains(collected, "did-work-log");
          // Default resource attributes stamped by the exporter.
          yield* expectUrlContains(collected, "alchemy.stack");
          // Exporter composition: the fixture merges a second otlp layer
          // whose traces url lands under /v1/second-traces — same spans,
          // second destination.
          yield* expectUrlContains(collected, "second-traces");

          // Custom exporter path: Effect.provide(Telemetry.layer(...)) on
          // the Worker init Effect replaces the built-in OTLP exporter.
          yield* expectUrlContains(collected, "otel-custom-test", {
            timeout: "120 seconds",
            label: "custom-path service.name",
          });
          yield* expectUrlContains(collected, "custom.child-span");
          yield* expectUrlContains(collected, "custom-work-log");

          // Durable Object event paths on deployed workerd: the Worker calls
          // its DO over HTTP and over RPC; each DO event is its own telemetry
          // scope. `state.waitUntil` is a no-op in DOs, so DO batches only
          // arrive if the DurableObjectBridge's flush actually completes
          // before/despite the event's I/O context winding down.
          const flushUrl = flush.url as string;
          yield* expectUrlContains(`${flushUrl}/`, "worker-saw:durable-object-ok", {
            timeout: "240 seconds",
            label: "event-flush worker via DO fetch",
          });
          yield* expectUrlContains(`${flushUrl}/rpc`, "worker-saw:durable-object-rpc-ok", {
            timeout: "120 seconds",
            label: "event-flush worker via DO rpc",
          });
          // The DO fetch event's child span…
          yield* expectUrlContains(collected, "otel-event-flush.child", {
            timeout: "120 seconds",
            label: "deployed DO fetch event batch",
          });
          // …and the DO RPC method event's child span both reach the
          // collector.
          yield* expectUrlContains(collected, "otel-event-flush.rpc", {
            timeout: "120 seconds",
            label: "deployed DO rpc event batch",
          });
          // A fiber the DO's instance phase forked records into the
          // instance's own exporters, flushed at the end of an event.
          yield* expectUrlContains(collected, "otel-event-flush.instance", {
            timeout: "120 seconds",
            label: "deployed DO instance-phase span",
          });
          // The DO RPC event continues the caller's trace: the method's spans
          // sit under a server span named for the method, under the caller's
          // client span of the same name, under the Worker span that made the
          // call. The Worker's own batch can land after the DO's, so poll.
          const client = yield* HttpClient.HttpClient;
          const spans = client.get(collected).pipe(
            Effect.flatMap((response) => response.json),
            Effect.flatMap(Schema.decodeUnknownEffect(Collected)),
            Effect.map(({ items }) =>
              items.flatMap(({ payload }) =>
                (payload.resourceSpans ?? []).flatMap((resource) =>
                  resource.scopeSpans.flatMap((scope) => scope.spans),
                ),
              ),
            ),
          );
          const complete = (chains: ReadonlyArray<ReadonlyArray<string | undefined>>) =>
            chains.length > 0 && chains.every((chain) => chain.every((name) => name !== undefined));
          const rpcCallers = yield* spans.pipe(
            Effect.map((all) => ancestorsOf(all, "otel-event-flush.rpc", 3)),
            Effect.repeat({
              schedule: Schedule.spaced("2 seconds"),
              until: complete,
              times: 30,
            }),
          );
          for (const chain of rpcCallers) {
            expect(chain).toEqual([
              "OtelEventFlushTarget/ping 2",
              "OtelEventFlushTarget/ping 3",
              "otel-event-flush.worker",
            ]);
          }
          // No span carries a method's wire name.
          expect((yield* spans).some((span) => span.name.includes("~alchemy"))).toBe(false);

          // Across scripts: a Durable Object another Worker hosts
          // (`.from(OtelRpcHost)`) and that Worker's RPC method
          // (`bindWorker(OtelRpcHost)`) both run as children of the calling
          // span, carried in the protocol envelope.
          const rpcCallerUrl = rpcCaller.url as string;
          yield* expectUrlContains(`${rpcCallerUrl}/object`, "caller-saw:pong", {
            timeout: "180 seconds",
            label: "cross-script Durable Object RPC",
          });
          yield* expectUrlContains(`${rpcCallerUrl}/service`, "caller-saw:hello rpc", {
            timeout: "120 seconds",
            label: "service-binding RPC",
          });
          const crossScript = yield* spans.pipe(
            Effect.map((all) => ({
              object: ancestorsOf(all, "otel-rpc.object.ping", 3),
              service: ancestorsOf(all, "otel-rpc.host.greet", 3),
            })),
            Effect.repeat({
              schedule: Schedule.spaced("2 seconds"),
              until: ({ object, service }) => complete(object) && complete(service),
              times: 30,
            }),
          );
          for (const chain of crossScript.object) {
            expect(chain).toEqual([
              "OtelRpcObject/ping 2",
              "OtelRpcObject/ping 3",
              "otel-rpc.caller.object",
            ]);
          }
          for (const chain of crossScript.service) {
            expect(chain).toEqual([
              "OtelRpcHost/greet 2",
              "OtelRpcHost/greet 3",
              "otel-rpc.caller.service",
            ]);
          }
          expect((yield* spans).some((span) => span.name.includes("~alchemy"))).toBe(false);

          // A streamed body's span ends after the handler returned; it still
          // reaches the collector because the body owns the event's
          // telemetry scope until it settles.
          yield* expectUrlContains(`${flushUrl}/stream`, "tail", {
            timeout: "120 seconds",
            label: "event-flush worker streamed body",
          });
          yield* expectUrlContains(collected, "otel-event-flush.stream-tail", {
            timeout: "120 seconds",
            label: "deployed streamed body batch",
          });
        }),
      { timeout: 600_000 },
    );
  },
);
