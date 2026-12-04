import * as Kubernetes from "@alchemy.run/kubernetes";
import type { ClusterTransport } from "@alchemy.run/kubernetes/ClusterAdapter";
import {
  awaitHookCompletion,
  orderHooks,
  prepareHook,
  runHookPhase,
} from "@alchemy.run/kubernetes/internal/helmHooks";
import type { KubernetesObjectDefinition } from "@alchemy.run/kubernetes/Objects";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { hookWireServer } from "./fixtures/slow-apiserver.ts";

const { test } = Test.make({ providers: Kubernetes.providers() });

const manifest = (
  name: string,
  options: {
    kind?: "Job" | "Pod" | "ConfigMap";
    weight?: string;
    events?: string;
    policy?: string;
  } = {},
): KubernetesObjectDefinition => ({
  apiVersion: options.kind === "Job" ? "batch/v1" : "v1",
  kind: options.kind ?? "ConfigMap",
  metadata: {
    namespace: "hooks",
    name,
    annotations: {
      "helm.sh/hook": options.events ?? "pre-install",
      ...(options.weight === undefined ? {} : { "helm.sh/hook-weight": options.weight }),
      ...(options.policy === undefined ? {} : { "helm.sh/hook-delete-policy": options.policy }),
    },
  },
});

const key = (object: KubernetesObjectDefinition) => `${object.kind}/${object.metadata.name}`;
type ResponseMode = "created" | "dropped" | "invalid-ack" | "denied";
type Live = { uid: string; object: KubernetesObjectDefinition };

const api = Effect.fn(function* (
  opts: {
    mode?: ResponseMode;
    running?: "Failed" | "Succeeded";
    disappeared?: boolean;
    deleteErrors?: boolean;
    onWorkloadGet?: () => void;
  } = {},
) {
  const stored = new Map<string, Live>();
  let serial = 0;
  const requests: { method: string; id: string }[] = [];
  const transport = yield* hookWireServer((req, res) => {
    const path = new URL(req.url ?? "/", "https://localhost").pathname;
    const [, collection, name] = /\/(configmaps|jobs|pods)(?:\/([^/]+))?$/.exec(path) ?? [];
    const kind = collection === "jobs" ? "Job" : collection === "pods" ? "Pod" : "ConfigMap";
    const id = `${kind}/${name ?? ""}`;
    const method = req.method ?? "";
    requests.push({ method, id });
    const respond = (code: number, payload?: unknown) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
    };
    if (method === "GET") {
      const live = stored.get(id);
      if (!live) return respond(404);
      if (kind !== "ConfigMap") opts.onWorkloadGet?.();
      if (opts.disappeared && kind !== "ConfigMap") return respond(404);
      const status =
        kind === "Job"
          ? {
              conditions: opts.running
                ? [{ type: opts.running === "Failed" ? "Failed" : "Complete", status: "True" }]
                : [],
            }
          : kind === "Pod"
            ? { phase: opts.running ?? "Running" }
            : undefined;
      return respond(200, {
        ...live.object,
        metadata: { ...live.object.metadata, uid: live.uid },
        status,
      });
    }
    if (method === "POST") {
      let body = "";
      req
        .setEncoding("utf8")
        .on("data", (data) => {
          body += data;
        })
        .on("end", () => {
          if (opts.mode === "denied") return respond(403, { detail: "TRANSFORMED_SECRET_WITNESS" });
          // Only this fixture's own declarations traverse this loopback server.
          const object = JSON.parse(body) as KubernetesObjectDefinition;
          const uid = "object-" + ++serial;
          stored.set(key(object), { uid, object });
          if (opts.mode === "dropped") return res.destroy();
          if (opts.mode === "invalid-ack") return respond(201, { invalid: true });
          return respond(201, { ...object, metadata: { ...object.metadata, uid } });
        });
      return;
    }
    if (method === "DELETE") {
      if (opts.deleteErrors) return respond(403, { detail: "TRANSFORMED_SECRET_WITNESS" });
      stored.delete(id);
      return respond(200, {});
    }
    return respond(422);
  });
  return { transport, stored, requests };
});

const run = (transport: ClusterTransport, ...objects: KubernetesObjectDefinition[]) =>
  runHookPhase(
    transport,
    orderHooks(objects.map(prepareHook)),
    "pre-install",
    "owner",
    "1:chart",
    () => Effect.succeed(true),
  );

test(
  "Helm stable weight/name/kind order and native phase/policy tokens",
  Effect.sync(() => {
    const hooks = orderHooks(
      [
        manifest("z", { weight: "9007199254740993" }),
        manifest("z", { weight: "9007199254740992" }),
        manifest("z", { weight: "9007199254740992", kind: "Job" }),
        manifest("b", { weight: " 1" }),
        manifest("a", { weight: "9223372036854775808" }),
        manifest("negative", { weight: "-9223372036854775808" }),
      ].map(prepareHook),
    );
    expect(hooks.map((hook) => hook.ref.kind + "/" + hook.ref.name + "/" + hook.weight)).toEqual([
      "ConfigMap/negative/-9223372036854775808",
      "ConfigMap/a/0",
      "ConfigMap/b/0",
      "ConfigMap/z/9007199254740992",
      "Job/z/9007199254740992",
      "ConfigMap/z/9007199254740993",
    ]);
    expect(
      prepareHook(
        manifest("x", { events: " PRE-INSTALL , post-install, test ", policy: " HOOK-SUCCEEDED " }),
      ).phases,
    ).toEqual(["pre-install", "post-install"]);
    expect(prepareHook(manifest("x", { events: "pre-install,zebra" })).phases).toEqual([]);
    expect([...prepareHook(manifest("x")).policies]).toEqual(["before-hook-creation"]);
    expect([...prepareHook(manifest("x", { policy: "" })).policies]).toEqual([]);
    expect([...prepareHook(manifest("x", { policy: "custom" })).policies]).toEqual([]);
  }),
  { tags: ["local", "provider:kubernetes", "provider:kubernetes:helmchart"] },
);

test(
  "wire-lost and malformed successful POST receipts only observe a matching witness; rejection does not",
  Effect.scoped(
    Effect.gen(function* () {
      for (const mode of ["dropped", "invalid-ack", "denied"] as const) {
        const harness = yield* api({ mode });
        const result = yield* Effect.exit(run(harness.transport, manifest("write")));
        const methods = harness.requests.map((request) => request.method);
        if (mode === "denied") {
          expect(methods).toEqual(["GET", "POST"]);
          expect(Exit.isFailure(result) && Cause.pretty(result.cause)).toContain("responded 403");
          expect(Exit.isFailure(result) && Cause.pretty(result.cause)).not.toContain(
            "TRANSFORMED_SECRET_WITNESS",
          );
        } else {
          expect(methods).toEqual(["GET", "POST", "GET"]);
          expect(Exit.isSuccess(result)).toBe(true);
          expect(harness.stored.get("ConfigMap/write")?.uid).toBe("object-1");
        }
      }
    }),
  ),
  { tags: ["local", "provider:kubernetes", "provider:kubernetes:helmchart"] },
);

test(
  "terminal failure retains all independent cleanup causes without exposing response bodies",
  Effect.scoped(
    Effect.gen(function* () {
      const harness = yield* api({ running: "Failed", deleteErrors: true });
      const result = yield* Effect.exit(
        run(
          harness.transport,
          manifest("a", { policy: "hook-succeeded" }),
          manifest("b", { policy: "hook-succeeded" }),
          manifest("job", { kind: "Job", policy: "hook-failed" }),
        ),
      );
      expect(
        harness.requests.filter((request) => request.method === "DELETE").map((r) => r.id),
      ).toEqual(["Job/job", "ConfigMap/b", "ConfigMap/a"]);
      expect(Exit.isFailure(result)).toBe(true);
      if (Exit.isFailure(result)) {
        const diagnostic = Cause.pretty(result.cause);
        expect(diagnostic).toContain("Kubernetes reported a terminal failure");
        expect(result.cause.reasons.length).toBe(4);
        expect(diagnostic).not.toContain("TRANSFORMED_SECRET_WITNESS");
      }
    }),
  ),
  { tags: ["local", "provider:kubernetes", "provider:kubernetes:helmchart"] },
);

test(
  "interrupting a running hook preserves its UID and prerequisites for same-generation recovery",
  Effect.scoped(
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const options: Parameters<typeof api>[0] = {
        onWorkloadGet: () => Effect.runSync(Deferred.succeed(entered, undefined)),
      };
      const harness = yield* api(options);
      const hooks = [
        manifest("dependency", { policy: "hook-succeeded" }),
        manifest("job", { kind: "Job", policy: "hook-failed" }),
      ];
      const running = yield* Effect.forkChild(run(harness.transport, ...hooks));
      yield* Deferred.await(entered);
      yield* Fiber.interrupt(running);
      const before = harness.stored.get("Job/job")?.uid;
      expect(before).toBeDefined();
      expect(harness.stored.has("ConfigMap/dependency")).toBe(true);
      expect(harness.requests.filter((request) => request.method === "DELETE").length).toBe(0);
      options.running = "Succeeded";
      yield* run(harness.transport, ...hooks);
      expect(harness.stored.get("Job/job")?.uid).toBe(before);
      expect(harness.stored.has("ConfigMap/dependency")).toBe(false);
      expect(harness.requests.filter((r) => r.method === "POST").length).toBe(2);
    }),
  ),
  { tags: ["local", "provider:kubernetes", "provider:kubernetes:helmchart"] },
);

test(
  "pending and disappearing workloads never look successful or start destructive cleanup",
  Effect.scoped(
    Effect.gen(function* () {
      for (const kind of ["Job", "Pod"] as const) {
        const vanished = yield* api({ disappeared: true });
        const res = yield* Effect.exit(
          run(vanished.transport, manifest("job", { kind, policy: "hook-failed" })),
        );
        expect(Exit.isFailure(res) && Cause.pretty(res.cause)).toContain(
          "disappeared or was replaced before completion",
        );
        expect(vanished.requests.some((r) => r.method === "DELETE")).toBe(false);
      }
      const hook = prepareHook(manifest("pending", { kind: "Job", policy: "hook-failed" }));
      const pending = Effect.succeed({
        _tag: "Present",
        metadata: { uid: "pending" },
        raw: { status: { conditions: [] } },
      } as const);
      const running = yield* Effect.forkChild(
        Effect.exit(awaitHookCompletion(hook, "pending", pending)),
      );
      yield* TestClock.adjust("5 minutes");
      const timedOut = yield* Fiber.join(running);
      expect(Exit.isFailure(timedOut) && Cause.pretty(timedOut.cause)).toContain(
        "timed out waiting",
      );
    }).pipe(Effect.provide(TestClock.layer())),
  ),
  { tags: ["local", "provider:kubernetes", "provider:kubernetes:helmchart"] },
);
