import * as Kubernetes from "@alchemy.run/kubernetes";
import {
  deleteObservedObject,
  installedObject,
  readObject,
  reconcileObjects,
  resolveKindSpec,
} from "@alchemy.run/kubernetes/Client";
import type { ClusterTransport } from "@alchemy.run/kubernetes/ClusterAdapter";
import { appliedObjectsMatch } from "@alchemy.run/kubernetes/internal/declared";
import {
  chartTransition,
  helmPhases,
  readHookAnnotations,
} from "@alchemy.run/kubernetes/internal/helm";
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
import * as Option from "effect/Option";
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
type ResponseMode = "created" | "dropped" | "invalid-ack" | "denied" | "post-conflict";
type Live = { uid: string; object: KubernetesObjectDefinition };

const api = Effect.fn(function* (
  opts: {
    mode?: ResponseMode;
    running?: "Failed" | "Succeeded";
    disappeared?: boolean;
    deleteErrors?: boolean;
    admit?: (object: KubernetesObjectDefinition) => KubernetesObjectDefinition;
    deleteConflict?: "same-uid" | "removed" | "replaced";
    recreateAfterDelete?: boolean;
    onWorkloadGet?: () => void;
  } = {},
) {
  const stored = new Map<string, Live>();
  let serial = 0;
  const requests: { method: string; id: string }[] = [];
  const transport = yield* hookWireServer((req, res) => {
    const path = new URL(req.url ?? "/", "https://localhost").pathname;
    const [, collection, name] =
      /\/(configmaps|jobs|pods|namespaces)(?:\/([^/]+))?$/.exec(path) ?? [];
    const kind =
      collection === "jobs"
        ? "Job"
        : collection === "pods"
          ? "Pod"
          : collection === "namespaces"
            ? "Namespace"
            : "ConfigMap";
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
          if (opts.mode === "post-conflict") return respond(409);
          // Only this fixture's own declarations traverse this loopback server.
          const object = JSON.parse(body) as KubernetesObjectDefinition;
          const uid = "object-" + ++serial;
          const admitted = opts.admit?.(object) ?? object;
          stored.set(key(object), { uid, object: admitted });
          if (opts.mode === "dropped") return res.destroy();
          if (opts.mode === "invalid-ack") return respond(201, { invalid: true });
          return respond(201, { ...admitted, metadata: { ...admitted.metadata, uid } });
        });
      return;
    }
    if (method === "DELETE") {
      if (opts.deleteErrors) return respond(403, { detail: "TRANSFORMED_SECRET_WITNESS" });
      if (opts.deleteConflict) {
        if (opts.deleteConflict === "removed") stored.delete(id);
        if (opts.deleteConflict === "replaced") {
          const previous = stored.get(id);
          if (previous) stored.set(id, { ...previous, uid: "foreign-uid" });
        }
        return respond(409);
      }
      const previous = stored.get(id);
      stored.delete(id);
      if (opts.recreateAfterDelete && previous)
        stored.set(id, { ...previous, uid: "racing-foreign-uid" });
      return respond(200, {});
    }
    return respond(422);
  });
  return { transport, stored, requests };
});

const prepare = (declaration: KubernetesObjectDefinition) => {
  const settings = readHookAnnotations(declaration.metadata.annotations);
  if (!settings) throw new Error("The fixture is missing a Helm hook annotation");
  return prepareHook(declaration, settings);
};

const run = (transport: ClusterTransport, ...objects: KubernetesObjectDefinition[]) =>
  runHookPhase(transport, orderHooks(objects.map(prepare)), "pre-install", "owner", "1:chart", () =>
    Effect.succeed(true),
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
      ].map(prepare),
    );
    expect(hooks.map((hook) => hook.ref.kind + "/" + hook.ref.name + "/" + hook.weight)).toEqual([
      "ConfigMap/negative/-9223372036854775808",
      "ConfigMap/a/0",
      "ConfigMap/b/0",
      "ConfigMap/z/9007199254740992",
      "Job/z/9007199254740992",
      "ConfigMap/z/9007199254740993",
    ]);
    expect([
      ...prepare(
        manifest("x", {
          events: " PRE-INSTALL , post-install, test ",
          policy: " HOOK-SUCCEEDED ",
        }),
      ).phases,
    ]).toEqual(["pre-install", "post-install"]);
    expect(prepare(manifest("x", { events: "pre-install,zebra" })).phases.size).toBe(0);
    expect([...prepare(manifest("x")).policies]).toEqual(["before-hook-creation"]);
    expect([...prepare(manifest("x", { policy: "" })).policies]).toEqual([]);
    expect([...prepare(manifest("x", { policy: "custom" })).policies]).toEqual([]);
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
      const hook = prepare(manifest("pending", { kind: "Job", policy: "hook-failed" }));
      const pending = Effect.succeed(
        Option.some({
          metadata: { uid: "pending", name: "pending", namespace: "hooks" },
          raw: { status: { conditions: [] } },
        }),
      );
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

test(
  "successful POST receipt must preserve routed identity, the ownership stamp and declared fields",
  Effect.scoped(
    Effect.gen(function* () {
      const declaration = {
        ...manifest("write", { policy: "hook-succeeded" }),
        data: { approved: "original" },
      };
      const defaulted = yield* api({
        admit: (object) => ({
          ...object,
          metadata: { ...object.metadata, labels: { injected: "allowed" } },
        }),
      });
      yield* run(defaulted.transport, declaration);
      expect(defaulted.requests.map((r) => r.method)).toEqual(["GET", "POST", "DELETE", "GET"]);

      const mutations = [
        (object: KubernetesObjectDefinition) => ({
          ...object,
          metadata: { ...object.metadata, name: "foreign" },
        }),
        (object: KubernetesObjectDefinition) => ({
          ...object,
          metadata: {
            ...object.metadata,
            annotations: {
              ...object.metadata.annotations,
              "alchemy.run/helm-hook-run": "other-generation",
            },
          },
        }),
        (object: KubernetesObjectDefinition) => ({
          ...object,
          metadata: {
            ...object.metadata,
            annotations: {
              ...object.metadata.annotations,
              "alchemy.run/helm-hook-owner": "another-owner",
            },
          },
        }),
        (object: KubernetesObjectDefinition) => ({ ...object, data: { approved: "mutated" } }),
      ];
      for (const admit of mutations) {
        const harness = yield* api({ admit });
        const result = yield* Effect.exit(run(harness.transport, declaration));
        expect(Exit.isFailure(result)).toBe(true);
        expect(harness.requests.map((r) => r.method)).toEqual(["GET", "POST"]);
        expect(harness.stored.get("ConfigMap/write")?.uid).toBe("object-1");
      }
    }),
  ),
  { tags: ["local", "provider:kubernetes", "provider:kubernetes:helmchart"] },
);

test(
  "discovery rejects invalid response shapes and protected GET errors omit server text",
  Effect.scoped(
    Effect.gen(function* () {
      const ref = {
        apiVersion: "example.acme.invalid/v1",
        kind: "Thing",
        name: "item",
        namespace: "hooks",
      };
      for (const body of [
        "<html>[TRANSFORMED_RESPONSE_SECRET]</html>",
        '{"resources":{"name":"things","kind":"Thing","namespaced":false}}',
        '{"resources":[{"name":"things","kind":"Thing","namespaced":"false"}]}',
        '{"resources":[{"name":"things","kind":"Thing"}]}',
        "null",
      ]) {
        const transport = yield* hookWireServer((_req, res) => res.writeHead(200).end(body));
        const rejected = yield* Effect.exit(resolveKindSpec({ transport, input: ref }));
        const causes = Exit.isFailure(rejected)
          ? Cause.pretty(rejected.cause)
          : "unexpected success";
        expect(causes).toContain("KubernetesInvalidResponse");
        expect(causes).not.toContain("TRANSFORMED_RESPONSE_SECRET");
        expect(causes).not.toContain("KubernetesNotFound");
      }

      const clusterScoped = yield* hookWireServer((_req, res) =>
        res
          .writeHead(200)
          .end(
            '{"resources":[{"name":"things/status","kind":"Thing","namespaced":false},{"name":"things","kind":"Thing","namespaced":false}]}',
          ),
      );
      const found = yield* resolveKindSpec({ transport: clusterScoped, input: ref });
      expect(found.scope).toBe("Cluster");
      expect(found.plural).toBe("things");

      const forbidden = yield* hookWireServer((_req, res) =>
        res.writeHead(403).end('{"message":"TRANSFORMED_RESPONSE_SECRET"}'),
      );
      const results = [
        yield* Effect.exit(resolveKindSpec({ transport: forbidden, input: ref })),
        yield* Effect.exit(
          readObject({
            transport: forbidden,
            object: { apiVersion: "v1", kind: "ConfigMap", name: "item", namespace: "hooks" },
            omitErrorBody: true,
          }),
        ),
      ];
      for (const result of results) {
        const causes = Exit.isFailure(result) ? Cause.pretty(result.cause) : "unexpected success";
        expect(causes).toContain("responded 403");
        expect(causes).not.toContain("TRANSFORMED_RESPONSE_SECRET");
      }
    }),
  ),
  { tags: ["local", "provider:kubernetes", "provider:kubernetes:helmchart"] },
);

test(
  "delete conflict only resolves after old UID is absent or was replaced, and a UID-less row grants no authority",
  Effect.scoped(
    Effect.gen(function* () {
      const object = manifest("witness");
      const install = { apiVersion: "v1", kind: "ConfigMap", name: "witness", namespace: "hooks" };
      const historical = yield* api();
      historical.stored.set("ConfigMap/witness", { uid: "foreign-uid", object });
      const missingUid = yield* Effect.exit(installedObject(historical.transport, install));
      expect(Exit.isFailure(missingUid) && Cause.pretty(missingUid.cause)).toContain(
        "No installed UID",
      );
      expect(historical.requests.map((r) => r.method)).toEqual(["GET"]);

      for (const deleteConflict of ["same-uid", "removed", "replaced"] as const) {
        const harness = yield* api({ deleteConflict });
        harness.stored.set("ConfigMap/witness", { uid: "old-uid", object });
        const result = yield* Effect.exit(
          deleteObservedObject(harness.transport, { ...install, uid: "old-uid" }),
        );
        expect(harness.requests.map((r) => r.method)).toEqual(["DELETE", "GET"]);
        if (deleteConflict === "same-uid") {
          expect(Exit.isFailure(result) && Cause.pretty(result.cause)).toContain("responded 409");
        } else {
          expect(Exit.isSuccess(result) && result.value).toBe(
            deleteConflict === "removed" ? "Absent" : "Replaced",
          );
        }
      }
    }),
  ),
  { tags: ["local", "provider:kubernetes", "provider:kubernetes:helmchart"] },
);

test(
  "only install or upgrade advances the ordinal or installs a new delete snapshot",
  Effect.sync(() => {
    const prior = { revision: 4, isUpgrade: true };
    expect(chartTransition(true, true, false, false)).toEqual({
      phases: helmPhases.install,
      revision: 1,
      isUpgrade: false,
      snapshot: "install",
    });
    expect(chartTransition(true, true, true, true, prior)).toEqual({
      phases: helmPhases.upgrade,
      revision: 5,
      isUpgrade: true,
      snapshot: "install",
    });
    for (const plan of [
      chartTransition(true, false, true, true, prior),
      chartTransition(true, true, true, false, prior),
    ]) {
      expect(plan).toEqual({
        phases: undefined,
        revision: 4,
        isUpgrade: true,
        snapshot: "preserve",
      });
    }
    expect(chartTransition(false, true, true, true, prior)).toEqual({
      phases: undefined,
      revision: 4,
      isUpgrade: false,
      snapshot: "disable",
    });
  }),
  { tags: ["local", "provider:kubernetes", "provider:kubernetes:helmchart"] },
);

test(
  "guarded repair does not patch a replacement and only creates a known missing name once",
  Effect.scoped(
    Effect.gen(function* () {
      const definition = {
        apiVersion: "v1",
        kind: "ConfigMap",
        metadata: { name: "app", namespace: "hooks" },
        data: { expected: "yes" },
      };
      const previousObjects = [
        { apiVersion: "v1", kind: "ConfigMap", name: "app", namespace: "hooks", uid: "old-uid" },
      ];
      const repair = (transport: ClusterTransport) =>
        reconcileObjects({
          transport,
          previousObjects,
          desiredObjects: [definition],
          recordUids: true,
        });
      const replacement = yield* api();
      replacement.stored.set("ConfigMap/app", { uid: "foreign-uid", object: definition });
      const blocked = yield* Effect.exit(repair(replacement.transport));
      expect(Exit.isFailure(blocked) && Cause.pretty(blocked.cause)).toContain("was replaced");
      expect(replacement.requests.map((r) => r.method)).toEqual(["GET"]);

      const absent = yield* api();
      const repaired = yield* repair(absent.transport);
      expect(absent.requests.map((r) => r.method)).toEqual(["GET", "POST"]);
      expect(repaired[0]?.uid).toBe("object-1");

      for (const mode of ["post-conflict", "dropped"] as const) {
        const raced = yield* api({ mode });
        const unresolved = yield* Effect.exit(repair(raced.transport));
        expect(Exit.isFailure(unresolved)).toBe(true);
        expect(raced.requests.map((r) => r.method)).toEqual(["GET", "POST"]);
      }
    }),
  ),
  { tags: ["local", "provider:kubernetes", "provider:kubernetes:helmchart"] },
);

test(
  "guarded stale prune does not cascade a child that recaptures its name after DELETE",
  Effect.scoped(
    Effect.gen(function* () {
      const harness = yield* api({ recreateAfterDelete: true });
      const child = {
        apiVersion: "v1",
        kind: "ConfigMap",
        name: "app",
        namespace: "hooks",
        uid: "old-child",
      };
      const parent = { apiVersion: "v1", kind: "Namespace", name: "hooks", uid: "old-namespace" };
      harness.stored.set("ConfigMap/app", { uid: child.uid, object: manifest("app") });
      harness.stored.set("Namespace/hooks", {
        uid: parent.uid,
        object: { apiVersion: "v1", kind: "Namespace", metadata: { name: "hooks" } },
      });
      yield* reconcileObjects({
        transport: harness.transport,
        previousObjects: [parent, child],
        desiredObjects: [],
        recordUids: true,
      });
      expect(harness.requests).toEqual([
        { method: "DELETE", id: "ConfigMap/app" },
        { method: "GET", id: "ConfigMap/app" },
      ]);
      expect(harness.stored.get("ConfigMap/app")?.uid).toBe("racing-foreign-uid");
      expect(harness.stored.get("Namespace/hooks")?.uid).toBe(parent.uid);
    }),
  ),
  { tags: ["local", "provider:kubernetes", "provider:kubernetes:helmchart"] },
);

test(
  "a Job receipt may omit nil Pod-template annotations, but cannot drop a declared annotation",
  Effect.scoped(
    Effect.gen(function* () {
      // The real NGF cert-generation chart renders a blank annotations key
      // here, and Kubernetes serializes the nil ObjectMeta map as absent.
      const templateSpec = {
        restartPolicy: "Never",
        containers: [{ name: "job", image: "example.invalid/job" }],
      };
      const job = (annotations: Record<string, string> | null) => ({
        ...manifest("cert-generator", { kind: "Job", policy: "hook-succeeded" }),
        spec: { template: { metadata: { annotations }, spec: templateSpec } },
      });
      const admit = (object: KubernetesObjectDefinition) => ({
        ...object,
        spec: { template: { metadata: {}, spec: templateSpec } },
      });
      const defaulted = yield* api({ running: "Succeeded", admit });
      yield* run(defaulted.transport, job(null));
      expect(defaulted.requests.map((r) => r.method)).toEqual([
        "GET",
        "POST",
        "GET",
        "DELETE",
        "GET",
      ]);

      const custom = { ...job(null), apiVersion: "examples.invalid/v1", kind: "Configuration" };
      expect(appliedObjectsMatch(admit(custom), custom, custom)).toBe(false);

      const modified = yield* api({ running: "Succeeded", admit });
      const blocked = yield* Effect.exit(
        run(modified.transport, job({ "test.example.com/required": "present" })),
      );
      expect(Exit.isFailure(blocked)).toBe(true);
      expect(modified.requests.map((r) => r.method)).toEqual(["GET", "POST"]);
    }),
  ),
  { tags: ["local", "provider:kubernetes", "provider:kubernetes:helmchart"] },
);
