import * as AWS from "@alchemy.run/aws";
import * as Kubernetes from "@alchemy.run/kubernetes";
import {
  HelmError,
  parseRenderedManifests,
  renderHelmChart,
} from "@alchemy.run/kubernetes/internal/helm";
import { describe as suite, expect, layer } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Drift from "alchemy/Drift";
import * as Provider from "alchemy/Provider";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import {
  destroyKindStack,
  KindTestCluster,
  kubectl,
  kubectlGet,
  type KindCluster,
} from "./fixtures/kind.ts";

const testOptions = { providers: Layer.mergeAll(AWS.providers(), Kubernetes.providers()) };
const { test, beforeAll, afterAll } = Test.make(testOptions);

// Rendering shells out to the local helm CLI (like Docker for image
// builds) — `helm` must be installed on the machine running this suite.
const chartDir = `${import.meta.dirname}/fixtures/chart`;

const describe = layer(NodeServices.layer);

const expectValuesFileGone = (secret: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const probe = yield* fs.makeTempDirectory({ prefix: "alchemy-helm-probe-" });
    const tmp = path.dirname(probe);
    yield* fs.remove(probe, { recursive: true });
    const entries = yield* fs.readDirectory(tmp);
    for (const entry of entries) {
      if (!entry.startsWith("alchemy-helm-")) continue;
      const valuesFile = path.join(tmp, entry, "values.json");
      if (!(yield* fs.exists(valuesFile))) continue;
      expect(yield* fs.readFileString(valuesFile)).not.toContain(secret);
    }
  });

describe("renderHelmChart (local fixture)", (it) => {
  it.effect(
    "renders values, release name, and namespace",
    () =>
      Effect.gen(function* () {
        const { objects } = yield* renderHelmChart({
          chart: chartDir,
          releaseName: "probe",
          namespace: "demo",
          values: { message: "hello-from-values" },
        });
        expect(objects).toHaveLength(1);
        const configMap = objects[0]! as unknown as {
          kind: string;
          metadata: { name: string };
          data: Record<string, string>;
        };
        expect(configMap.kind).toBe("ConfigMap");
        expect(configMap.metadata.name).toBe("probe-config");
        expect(configMap.data.message).toBe("hello-from-values");
        expect(configMap.data.release).toBe("probe");
        expect(configMap.data.namespace).toBe("demo");
      }),
    { tags: ["provider:kubernetes", "provider:kubernetes:helmchart", "local"] },
  );

  it.effect(
    "unwraps Redacted values before writing the values file",
    () =>
      Effect.gen(function* () {
        const secret = "helm-values-sentinel";
        const { objects } = yield* renderHelmChart({
          chart: chartDir,
          releaseName: "probe",
          namespace: "demo",
          values: { message: Redacted.make(secret) },
        });
        const configMap = objects[0] as unknown as { data: { message: string } };
        expect(configMap.data.message).toBe(secret);
        expect(configMap.data.message).not.toBe("<redacted>");
        yield* expectValuesFileGone(secret);
      }),
    { tags: ["provider:kubernetes", "provider:kubernetes:helmchart", "local"] },
  );

  it.effect(
    "values toggle conditional templates on and off",
    () =>
      Effect.gen(function* () {
        const { objects: withoutSecond } = yield* renderHelmChart({
          chart: chartDir,
          releaseName: "probe",
          namespace: "demo",
        });
        expect(withoutSecond).toHaveLength(1);

        const { objects: withSecond } = yield* renderHelmChart({
          chart: chartDir,
          releaseName: "probe",
          namespace: "demo",
          values: { secondConfigMap: { enabled: true } },
        });
        expect(withSecond).toHaveLength(2);
        expect(withSecond.map((object) => object.metadata.name).sort()).toEqual([
          "probe-config",
          "probe-second",
        ]);
      }),
    { tags: ["provider:kubernetes", "provider:kubernetes:helmchart", "local"] },
  );

  // Regression for #1312: the fixture chart ships a `helm.sh/hook: pre-delete`
  // Job. HelmChart has no Helm release and no hook lifecycle, so the hook
  // must never enter the managed-object graph (where it would be created and
  // reconciled like an ordinary workload on every deploy).
  it.effect(
    "excludes Helm lifecycle hooks from the render",
    () =>
      Effect.gen(function* () {
        const { objects } = yield* renderHelmChart({
          chart: chartDir,
          releaseName: "probe",
          namespace: "demo",
        });
        expect(objects.map((object) => object.kind)).not.toContain("Job");
        expect(objects.map((object) => object.metadata.name)).toEqual(["probe-config"]);
      }),
    { tags: ["provider:kubernetes", "provider:kubernetes:helmchart", "local"] },
  );

  it.effect(
    "scrubs Redacted values from helm stderr",
    () =>
      Effect.gen(function* () {
        const secret = "helm-stderr-sentinel";
        const result = yield* Effect.result(
          renderHelmChart({
            chart: chartDir,
            releaseName: "probe",
            namespace: "demo",
            values: { message: Redacted.make(secret), fail: true },
          }),
        );
        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure._tag).toBe("HelmError");
          expect(result.failure.message).not.toContain(secret);
          expect(result.failure.message).not.toContain(secret.toUpperCase().slice(0, 40));
        }
        yield* expectValuesFileGone(secret);
      }),
    { tags: ["provider:kubernetes", "provider:kubernetes:helmchart", "local"] },
  );

  it.effect(
    "a bad chart reference fails with a typed HelmError",
    () =>
      Effect.gen(function* () {
        const result = yield* Effect.result(
          renderHelmChart({
            chart: `${chartDir}-does-not-exist`,
            releaseName: "probe",
            namespace: "demo",
          }),
        );
        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure._tag).toBe("HelmError");
        }
      }),
    { tags: ["provider:kubernetes", "provider:kubernetes:helmchart", "local"] },
  );
});

describe("parseRenderedManifests", (it) => {
  it.effect(
    "ignores Helm OCI pull metadata",
    () =>
      Effect.gen(function* () {
        const { objects } = yield* parseRenderedManifests(
          "oci://registry.example.test/charts/example",
          `Pulled: registry.example.test/charts/example:1.2.3
Digest: sha256:0123456789abcdef
---
apiVersion: v1
kind: ConfigMap
metadata:
  name: example
`,
        );

        expect(objects).toHaveLength(1);
        expect(objects[0]?.kind).toBe("ConfigMap");
        expect(objects[0]?.metadata.name).toBe("example");
      }),
    { tags: ["unit", "provider:kubernetes", "provider:kubernetes:helmchart", "local"] },
  );

  const parserTags = [
    "unit",
    "provider:kubernetes",
    "provider:kubernetes:helmchart",
    "local",
  ] as const;

  it.effect(
    "excludes helm.sh/hook-annotated objects (#1312)",
    () =>
      Effect.gen(function* () {
        const { objects } = yield* parseRenderedManifests(
          "example",
          `apiVersion: v1
kind: ConfigMap
metadata:
  name: ordinary
---
apiVersion: batch/v1
kind: Job
metadata:
  name: uninstall-hook
  annotations:
    helm.sh/hook: pre-delete
---
apiVersion: v1
kind: Pod
metadata:
  name: smoke-test
  annotations:
    "helm.sh/hook": test
`,
        );

        expect(objects.map((object) => object.metadata.name)).toEqual(["ordinary"]);
      }),
    { tags: ["unit", "provider:kubernetes", "provider:kubernetes:helmchart", "local"] },
  );

  it.effect(
    "ignores generated-name test and rollback hooks without validating them as managed resources",
    () =>
      Effect.gen(function* () {
        const docs = yield* parseRenderedManifests(
          "example",
          `apiVersion: v1
kind: ConfigMap
metadata: { name: supported, annotations: { helm.sh/hook: pre-install } }
---
apiVersion: v1
kind: Pod
metadata: { generateName: test-, annotations: { helm.sh/hook: "test,pre-rollback" } }`,
          [],
          true,
        );
        expect(docs.objects).toEqual([]);
        expect(docs.hooks.map((hook) => hook.declaration.metadata.name)).toEqual(["supported"]);
      }),
    { tags: ["unit", "provider:kubernetes", "provider:kubernetes:helmchart", "local"] },
  );

  it.effect(
    "rejects malformed hook annotations and preserves arbitrary resource and metadata fields",
    () =>
      Effect.gen(function* () {
        const manifest = "apiVersion: sample.example/v1\nkind: Arbitrary\n";
        for (const [key, value] of [
          ["helm.sh/hook", "7"],
          ["helm.sh/hook-delete-policy", "7"],
        ]) {
          for (const includeHooks of [false, true]) {
            const result = yield* Effect.result(
              parseRenderedManifests(
                "example",
                manifest + `metadata: { name: hook, annotations: { ${key}: ${value} } }`,
                [],
                includeHooks,
              ),
            );
            expect(Result.isFailure(result)).toBe(true);
          }
        }
        const {
          objects: [object],
        } = yield* parseRenderedManifests(
          "example",
          manifest +
            `
metadata: { name: open, customField: { arbitrary: [true, 2] } }
spec: { unknown: { nested: { arbitrary: [null, false, 3] } } }
status: { vendorExtension: foo }
`,
        );
        expect(object).toEqual({
          apiVersion: "sample.example/v1",
          kind: "Arbitrary",
          metadata: { name: "open", customField: { arbitrary: [true, 2] } },
          spec: { unknown: { nested: { arbitrary: [null, false, 3] } } },
          status: { vendorExtension: "foo" },
        });
      }),
    { tags: parserTags },
  );

  it.effect(
    "retains YAML stream and alias semantics without expanding literal merge-like keys",
    () =>
      Effect.gen(function* () {
        const rendered = yield* parseRenderedManifests(
          "yaml compatibility",
          `---
# Empty document.
---
apiVersion: v1
kind: ConfigMap
metadata: { name: config }
data:
  base: &base { label: "01" }
  exact: { <<: *base }
  block: |-
    first
    second
---
`,
        );
        expect(rendered.objects).toHaveLength(1);
        expect(rendered.objects[0]?.data).toEqual({
          base: { label: "01" },
          exact: { "<<": { label: "01" } },
          block: "first\nsecond",
        });
      }),
    { tags: parserTags },
  );

  it.effect(
    "rejects pull-shaped metadata for non-OCI charts",
    () =>
      Effect.gen(function* () {
        const result = yield* Effect.result(
          parseRenderedManifests(
            "example",
            `Pulled: registry.example.test/charts/example:1.2.3
Digest: sha256:0123456789abcdef
`,
          ),
        );

        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure._tag).toBe("HelmError");
        }
      }),
    { tags: ["unit", "provider:kubernetes", "provider:kubernetes:helmchart", "local"] },
  );

  it.effect(
    "rejects pull metadata that is not the leading OCI preamble",
    () =>
      Effect.gen(function* () {
        const result = yield* Effect.result(
          parseRenderedManifests(
            "oci://registry.example.test/charts/example",
            `apiVersion: v1
kind: ConfigMap
metadata:
  name: example
---
Pulled: registry.example.test/charts/example:1.2.3
Digest: sha256:0123456789abcdef
`,
          ),
        );

        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure._tag).toBe("HelmError");
        }
      }),
    { tags: ["unit", "provider:kubernetes", "provider:kubernetes:helmchart", "local"] },
  );

  const expectScrubbedMessage = (
    result: Result.Result<unknown, { message: string }>,
    secret: string,
    includes: string,
  ) => {
    expect(Result.isFailure(result)).toBe(true);
    if (!Result.isFailure(result)) return;
    expect(result.failure.message).toContain(includes);
    expect(result.failure.message).not.toContain(secret);
  };

  const expectScrubbedHelmError = (failure: unknown, secret: string) => {
    expect(failure).toBeInstanceOf(HelmError);
    if (!(failure instanceof HelmError)) return;
    expect(failure.message).toContain("Failed to parse rendered manifests");
    expect(failure.message).not.toContain(secret);
  };

  it.effect(
    "leaves credentials in successfully parsed objects",
    () =>
      Effect.gen(function* () {
        const secret = "helm-kept-secret";
        const { objects } = yield* parseRenderedManifests(
          "example",
          `apiVersion: v1
kind: ConfigMap
metadata:
  name: example
data:
  token: ${secret}
`,
          [secret],
        );
        const configMap = objects[0] as { data?: { token?: string } };
        expect(configMap.data?.token).toBe(secret);
      }),
    { tags: parserTags },
  );

  it.effect(
    "scrubs credentials from invalid rendered documents",
    () =>
      Effect.gen(function* () {
        const secret = "helm-object-secret";
        expectScrubbedMessage(
          yield* Effect.result(parseRenderedManifests("example", `${secret}\n`, [secret])),
          secret,
          "non-object",
        );
        const missingVersion = yield* Effect.result(
          parseRenderedManifests(
            "example",
            `kind: ConfigMap
data:
  token: ${secret}
`,
            [secret],
          ),
        );
        expectScrubbedMessage(missingVersion, secret, "without apiVersion/kind");
        expectScrubbedMessage(
          yield* Effect.result(
            parseRenderedManifests(
              "example",
              `apiVersion: v1
kind: ${secret}
metadata: {}
`,
              [secret],
            ),
          ),
          secret,
          "without metadata.name",
        );
      }),
    { tags: parserTags },
  );

  it.effect(
    "omits raw document fragments regardless of transformation or size",
    () =>
      Effect.gen(function* () {
        // Helm can transform values in ways that redaction cannot reverse.
        const secret = `boundary-secret-${"Z".repeat(240)}`;
        const result = yield* Effect.result(
          parseRenderedManifests("example", `token: ${secret.toUpperCase()}\n`, [secret]),
        );
        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure.message).toContain("without apiVersion/kind");
          expect(result.failure.message).not.toContain(secret.toUpperCase().slice(0, 40));
          expect(result.failure.message).not.toContain(secret);
          expect(result.failure.message).not.toContain(secret.slice(0, 40));
          expect(result.failure.message).not.toContain(secret.slice(20, 80));
        }
      }),
    { tags: parserTags },
  );

  it.effect(
    "returns a typed error for malformed YAML without the credential",
    () =>
      Effect.gen(function* () {
        const secret = "helm-yaml-secret";
        const parsed = yield* Effect.result(
          parseRenderedManifests("example", `token: "${secret}\n`, [secret]),
        );
        expect(Result.isFailure(parsed)).toBe(true);
        if (Result.isFailure(parsed)) {
          expectScrubbedHelmError(parsed.failure, secret);
          expect(parsed.failure.message).toContain("Failed to parse");
        }

        const alias = "helm-alias-secret";
        const thrown = yield* Effect.result(
          parseRenderedManifests("example", `*${alias}\n`, [alias]),
        );
        expect(Result.isFailure(thrown)).toBe(true);
        if (Result.isFailure(thrown)) {
          expectScrubbedHelmError(thrown.failure, alias);
          expect(thrown.failure.message).toContain("Failed to parse");
        }
      }),
    { tags: parserTags },
  );
});

// Ungated probe: chart objects live in-cluster with no cloud-side
// enumeration attributing them to alchemy, so `list()` is intentionally
// empty. Proves the provider is registered and its record type-checks; the
// live apply path rides the gated Deployment E2E cluster
// (Deployment.test.ts).
test.provider(
  "list returns an empty array (in-cluster objects)",
  () =>
    Effect.gen(function* () {
      const provider = yield* Provider.findProvider(Kubernetes.HelmChart);
      const all = yield* provider.list();
      expect(Array.isArray(all)).toBe(true);
      expect(all).toEqual([]);
    }),
  { tags: ["provider:aws", "provider:kubernetes", "provider:kubernetes:helmchart", "local"] },
);

const kindStack = Core.scratchStack(testOptions, "KubernetesHelmChartKind");

// Creates a real kind cluster (~30s); needs Docker, kind, kubectl, and helm.
suite(
  "Kubernetes HelmChart on kind",
  {
    tags: [
      "provider:kubernetes",
      "provider:kubernetes:helmchart",
      "provider:kubernetes:localcluster",
      "live",
    ],
  },
  () => {
    let cluster: KindCluster;
    const ns = ["--namespace", "default"];
    const readConfigMap = (name: string, namespace = "default") =>
      kubectlGet(cluster, ["configmap", name, "--namespace", namespace]);

    beforeAll(
      Effect.gen(function* () {
        yield* kindStack.destroy();
        cluster = yield* kindStack.deploy(KindTestCluster("helm"));
      }),
      { timeout: 300_000 },
    );

    afterAll.skipIf(!!process.env.NO_DESTROY)(
      Effect.suspend(() => destroyKindStack(kindStack, cluster)),
      { timeout: 180_000 },
    );

    test.provider(
      "Redacted values reach the cluster unwrapped and drift tracks the release's objects",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();
          const secret = "helm-live-sentinel";
          const chart = (id: string, values: Record<string, unknown>) =>
            Kubernetes.HelmChart(id, {
              cluster: cluster.connection,
              chart: chartDir,
              releaseName: id.toLowerCase(),
              values,
            });
          yield* stack.deploy(
            Effect.all([
              chart("Steady", { message: Redacted.make(secret) }),
              chart("Annotated", { message: "annotated" }),
              chart("Edited", { message: "declared" }),
              chart("Pruned", { message: "pruned", secondConfigMap: { enabled: true } }),
            ]),
          );

          // The values file carried the plaintext, not the placeholder.
          const steady = yield* readConfigMap("steady-config");
          expect(steady.data.message).toBe(secret);
          expect(yield* readConfigMap("pruned-second")).toBeDefined();

          const detect = Drift.detect({ name: stack.name, stage: stack.stage });
          const baseline = yield* detect;
          for (const id of ["Steady", "Annotated", "Edited", "Pruned"]) {
            expect({ id, action: baseline.resources[id]?.action }).toEqual({
              id,
              action: "unchanged",
            });
          }

          // An undeclared annotation is not drift; a declared data edit and a
          // deleted chart object are.
          yield* kubectl(cluster, [
            "annotate",
            "configmap",
            "annotated-config",
            "example.com/owner=someone-else",
            ...ns,
          ]);
          yield* kubectl(cluster, [
            "patch",
            "configmap",
            "edited-config",
            "--type",
            "merge",
            "-p",
            JSON.stringify({ data: { message: "edited" } }),
            ...ns,
          ]);
          yield* kubectl(cluster, ["delete", "configmap", "pruned-second", ...ns]);
          const steadyVersion = steady.metadata.resourceVersion;

          const after = yield* detect;
          expect(after.resources.Steady?.action).toBe("unchanged");
          expect(after.resources.Annotated?.action).toBe("unchanged");
          expect(after.resources.Edited?.action).toBe("drifted");
          expect(after.resources.Pruned?.action).toBe("drifted");
          // Drift reads are GETs: the untouched object was not written.
          expect((yield* readConfigMap("steady-config")).metadata.resourceVersion).toBe(
            steadyVersion,
          );

          yield* stack.destroy();
          for (const name of [
            "steady-config",
            "annotated-config",
            "edited-config",
            "pruned-config",
          ]) {
            expect(yield* readConfigMap(name)).toBe(undefined);
          }
        }),
      { timeout: 180_000 },
    );

    // Reuse the cluster's own kube-proxy executable: --version completes
    // and an unknown flag fails. The fixtures need no remote workload image.
    const fixtureImage = () =>
      kubectl(cluster, [
        "get",
        "daemonset",
        "kube-proxy",
        "-n",
        "kube-system",
        "-o",
        "jsonpath={.spec.template.spec.containers[0].image}",
      ]);
    const hookChart = (
      namespace: string,
      chart: string,
      image: string,
      payload: string,
      fail = false,
    ) =>
      Kubernetes.HelmChart("HookChart", {
        cluster: cluster.connection,
        chart,
        releaseName: "hooks",
        namespace,
        createNamespace: true,
        hooks: true,
        values: { image, payload: Redacted.make(payload), fail },
      });
    const hookDir = `${import.meta.dirname}/fixtures/hook-chart`;

    test.provider(
      "rejects invalid CRD scope and physical identity collisions before any write",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();
          for (const conflict of ["ordinary", "two-hooks", "cluster", "custom", "malformed-crd"]) {
            const namespace = "helm-collision-" + conflict;
            const result = yield* Effect.exit(
              stack.deploy(
                Kubernetes.HelmChart("Collision", {
                  cluster: cluster.connection,
                  chart: hookDir,
                  releaseName: "collision",
                  namespace,
                  createNamespace: true,
                  hooks: true,
                  values: { image: "unused", payload: "unused", conflict },
                }),
              ),
            );
            expect(Exit.isFailure(result) ? Cause.pretty(result.cause) : "succeeded").toContain(
              conflict === "malformed-crd"
                ? "contains an invalid CRD scope, kind or served version"
                : conflict === "custom"
                  ? "hooks.example.org/Example/_cluster/sample has a conflicting identity in pre-install"
                  : conflict === "cluster"
                    ? "rbac.authorization.k8s.io/ClusterRole/_cluster/permissions has a conflicting identity in pre-install"
                    : `autoscaling/HorizontalPodAutoscaler/${namespace}/scale has a conflicting identity in pre-install`,
            );
            expect(yield* kubectlGet(cluster, ["namespace", namespace])).toBe(undefined);
          }
        }).pipe(Effect.ensuring(stack.destroy().pipe(Effect.orDie))),
      { timeout: 90_000 },
    );

    test.provider(
      "orders and waits for real hooks, rotates only on change, and destroys the installed revision",
      (stack) =>
        Effect.scoped(
          Effect.gen(function* () {
            yield* stack.destroy();
            const image = yield* fixtureImage();
            const namespace = "helm-lifecycle";
            const fs = yield* FileSystem.FileSystem;
            const chart = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-helm-hooks-" });
            yield* fs.copy(hookDir, chart);
            const release = (payload: string) => hookChart(namespace, chart, image, payload);
            const get = (kind: string, name: string) =>
              kubectlGet(cluster, [kind, name, "-n", namespace]);
            const installed = yield* stack.deploy(release("first"));
            expect(installed.objects.map((obj) => obj.name).sort()).toEqual(
              ["app", namespace].sort(),
            );
            const initial = yield* get("job", "cert-generator");
            expect(initial?.status.succeeded).toBe(1);
            expect(initial.metadata.annotations.purpose).toBe("install");
            expect((yield* get("pod", "after-write"))?.status.phase).toBe("Succeeded");
            for (const kind of ["serviceaccount", "role", "rolebinding"]) {
              expect(yield* get(kind, "cert-generator")).toBe(undefined);
            }
            expect(yield* get("configmap", "priority")).toBe(undefined);
            expect(yield* get("configmap", "unsupported")).toBe(undefined);
            expect(Redacted.isRedacted(installed.hookGeneration?.deleteHooks)).toBe(true);

            let latest = initial.metadata.uid;
            for (const payload of ["second", "first", "second"]) {
              yield* stack.deploy(release(payload));
              const rotated = yield* get("job", "cert-generator");
              expect(rotated.status.succeeded).toBe(1);
              expect(rotated.metadata.annotations.purpose).toBe("upgrade");
              expect(rotated.metadata.uid).not.toBe(latest);
              latest = rotated.metadata.uid;
            }
            yield* stack.deploy(release("second"));
            expect((yield* get("job", "cert-generator")).metadata.uid).toBe(latest);
            yield* kubectl(cluster, ["delete", "configmap", "app", "-n", namespace]);
            yield* Drift.repair({ name: stack.name, stage: stack.stage });
            expect((yield* get("configmap", "app"))?.data.payload).toBe("second");
            expect((yield* get("job", "cert-generator")).metadata.uid).toBe(latest);
            // Destroy must not re-render a mutable or unavailable chart directory.
            yield* fs.remove(chart, { recursive: true });
            yield* stack.destroy();
            expect((yield* readConfigMap(`post-delete-${namespace}`))?.data.payload).toBe("second");
            yield* kubectl(cluster, [
              "delete",
              "configmap",
              `post-delete-${namespace}`,
              "-n",
              "default",
            ]);
          }),
        ).pipe(Effect.ensuring(stack.destroy().pipe(Effect.orDie))),
      { timeout: 300_000 },
    );

    test.provider(
      "refuses foreign hooks, resumes an interrupted generation and cleans failed hooks",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();
          const image = yield* fixtureImage();
          const namespace = "helm-hook-recovery";
          const release = (fail: boolean) => hookChart(namespace, hookDir, image, "same", fail);
          const get = (kind: string, name: string) =>
            kubectlGet(cluster, [kind, name, "-n", namespace]);
          // A foreign Pod blocks the post hook after a real pre-install Job ran.
          yield* kubectl(cluster, ["create", "namespace", namespace]);
          yield* kubectl(cluster, [
            "run",
            "after-write",
            "-n",
            namespace,
            "--restart=Never",
            "--image",
            image,
            "--command",
            "--",
            "/usr/local/bin/kube-proxy",
            "--version",
          ]);
          const foreign = yield* get("pod", "after-write");
          const first = yield* Effect.exit(stack.deploy(release(false)));
          expect(Exit.isFailure(first) ? Cause.pretty(first.cause) : "succeeded").toContain(
            "outside this chart instance",
          );
          expect((yield* get("pod", "after-write")).metadata.uid).toBe(foreign.metadata.uid);
          const retained = yield* get("job", "cert-generator");
          expect(retained?.status.succeeded).toBe(1);
          // Both candidates have the same public hash: the changed secret must
          // not consume a successful witness from a different Job declaration.
          const changedInput = yield* Effect.exit(
            stack.deploy(hookChart(namespace, hookDir, image, "changed")),
          );
          expect(
            Exit.isFailure(changedInput) ? Cause.pretty(changedInput.cause) : "succeeded",
          ).toContain("does not match the rendered declaration");
          expect((yield* get("job", "cert-generator")).metadata.uid).toBe(retained.metadata.uid);
          yield* kubectl(cluster, ["delete", "pod", "after-write", "-n", namespace]);
          yield* stack.deploy(release(false));
          expect((yield* get("job", "cert-generator")).metadata.uid).toBe(retained.metadata.uid);

          // This generation configures hook-failed only: never implicitly destroy
          // the retained job without before-hook-creation.
          const conflict = yield* Effect.exit(stack.deploy(release(true)));
          expect(Exit.isFailure(conflict) ? Cause.pretty(conflict.cause) : "succeeded").toContain(
            "deletion policy",
          );
          yield* kubectl(cluster, ["delete", "job", "cert-generator", "-n", namespace]);
          const failed = yield* Effect.exit(stack.deploy(release(true)));
          expect(Exit.isFailure(failed) ? Cause.pretty(failed.cause) : "succeeded").toContain(
            "terminal failure",
          );
          expect(yield* get("job", "cert-generator")).toBe(undefined);
          expect(yield* get("serviceaccount", "cert-generator")).toBe(undefined);
          // Model replay after this release's namespace was removed. A new
          // namespace and same-named ordinary object must survive destruction.
          yield* kubectl(cluster, ["delete", "namespace", namespace]);
          yield* kubectl(cluster, ["create", "namespace", namespace]);
          yield* kubectl(cluster, [
            "create",
            "configmap",
            "app",
            "-n",
            namespace,
            "--from-literal=foreign=yes",
          ]);
          const replacement = yield* get("configmap", "app");
          yield* stack.destroy();
          expect((yield* get("configmap", "app")).metadata.uid).toBe(replacement.metadata.uid);
          expect((yield* readConfigMap(`post-delete-${namespace}`))?.data.payload).toBe("same");
          yield* kubectl(cluster, ["delete", "namespace", namespace]);
          yield* kubectl(cluster, [
            "delete",
            "configmap",
            `post-delete-${namespace}`,
            "-n",
            "default",
            "--ignore-not-found",
          ]);
        }).pipe(Effect.ensuring(stack.destroy().pipe(Effect.orDie))),
      { timeout: 300_000 },
    );

    test.provider(
      "neither drift repair nor destroy takes over or cascades a replacement child",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();
          const namespace = "helm-foreign-child";
          yield* Effect.gen(function* () {
            const image = yield* fixtureImage();
            const state = yield* stack.deploy(
              Kubernetes.HelmChart("External", {
                cluster: cluster.connection,
                chart: hookDir,
                releaseName: "external",
                namespace,
                hooks: true,
                createNamespace: true,
                values: { image, payload: "owned" },
              }),
            );
            const old = state.objects.find((object) => object.name === "app")?.uid;
            expect(old).toBeDefined();
            yield* kubectl(cluster, ["delete", "configmap", "app", "-n", namespace]);
            yield* kubectl(cluster, [
              "create",
              "configmap",
              "app",
              "-n",
              namespace,
              "--from-literal=payload=owned",
            ]);
            const replacement = yield* readConfigMap("app", namespace);
            expect(replacement?.metadata.uid).not.toBe(old);
            const repair = yield* Effect.exit(
              Drift.repair({ name: stack.name, stage: stack.stage }),
            );
            expect(Exit.isFailure(repair) && Cause.pretty(repair.cause)).toContain(
              "was replaced or is terminating",
            );
            expect((yield* readConfigMap("app", namespace))?.metadata.uid).toBe(
              replacement?.metadata.uid,
            );
            yield* stack.destroy();
            expect((yield* readConfigMap("app", namespace))?.metadata.uid).toBe(
              replacement?.metadata.uid,
            );
            yield* kubectl(cluster, [
              "delete",
              "configmap",
              `post-delete-${namespace}`,
              "-n",
              "default",
            ]);
          }).pipe(Effect.ensuring(stack.destroy().pipe(Effect.orDie)));
          yield* kubectl(cluster, ["delete", "namespace", namespace]);
        }),
      { timeout: 150_000 },
    );

    test.provider(
      "turning createNamespace off releases the Namespace and prunes dropped objects",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();
          const namespace = "alchemy-helm-shared";
          const release = (createNamespace: boolean, second: boolean) =>
            Kubernetes.HelmChart("Shared", {
              cluster: cluster.connection,
              chart: chartDir,
              releaseName: "shared",
              namespace,
              createNamespace,
              values: { message: "shared", secondConfigMap: { enabled: second } },
            });

          const created = yield* stack.deploy(release(true, true));
          expect(created.objects.map((object) => object.kind).sort()).toEqual([
            "ConfigMap",
            "ConfigMap",
            "Namespace",
          ]);
          expect(yield* readConfigMap("shared-second", namespace)).toBeDefined();

          const released = yield* stack.deploy(release(false, false));
          expect(released.objects.map((object) => object.name)).toEqual(["shared-config"]);
          // The dropped chart object is deleted; the released Namespace stays.
          expect(yield* readConfigMap("shared-second", namespace)).toBe(undefined);
          expect(yield* readConfigMap("shared-config", namespace)).toBeDefined();
          expect(yield* kubectlGet(cluster, ["namespace", namespace])).toBeDefined();

          yield* stack.destroy();
          expect(yield* readConfigMap("shared-config", namespace)).toBe(undefined);
          // No longer tracked, so destroy leaves it; clean it up out of band.
          expect(yield* kubectlGet(cluster, ["namespace", namespace])).toBeDefined();
          yield* kubectl(cluster, ["delete", "namespace", namespace, "--wait=false"]);
        }),
      { timeout: 180_000 },
    );
  },
);
