import * as AWS from "@alchemy.run/aws";
import * as Kubernetes from "@alchemy.run/kubernetes";
import {
  HelmError,
  parseRenderedManifests,
  renderHelmChart,
} from "@alchemy.run/kubernetes/internal/helm";
import { hooksOf, type HookPhase } from "@alchemy.run/kubernetes/internal/helmHooks";
import { describe as suite, expect, layer } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Drift from "alchemy/Drift";
import * as Provider from "alchemy/Provider";
import * as Cause from "effect/Cause";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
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
const hookChartDir = `${import.meta.dirname}/fixtures/hook-chart`;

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

  // Regression for #1312: a hook must never enter the managed-object graph,
  // where it would be created and reconciled on every deploy.
  it.effect(
    "returns hooks apart from the chart's objects",
    () =>
      Effect.gen(function* () {
        const { objects, hooks } = yield* renderHelmChart({
          chart: hookChartDir,
          releaseName: "probe",
          namespace: "demo",
          values: { image: "unused" },
        });
        expect(objects.map((object) => object.metadata.name)).toEqual([
          "widgets.hooks.alchemy.test",
          "app",
        ]);
        // The test Pod has no name, and no deploy runs it.
        expect(hooks.map((hook) => hook.metadata.name).sort()).toEqual([
          "a-verify",
          "after-apply",
          "after-delete",
          "before-delete",
          "migrate",
          "settings",
          "short-lived",
          "z-prepare",
        ]);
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
          expect(result.failure.message).toContain("<redacted>");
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

  it.effect(
    "orders a phase's hooks by weight, then name, and ignores unknown events",
    () =>
      Effect.gen(function* () {
        const hook = (name: string, event: string, weight?: string) => `apiVersion: v1
kind: ConfigMap
metadata:
  name: ${name}
  annotations:
    helm.sh/hook: ${event}
${weight === undefined ? "" : `    helm.sh/hook-weight: "${weight}"`}
`;
        const { objects, hooks } = yield* parseRenderedManifests(
          "example",
          [
            hook("b", "pre-install"),
            hook("a", "PRE-INSTALL, post-delete"),
            hook("not-a-number", "pre-install", "1.5"),
            hook("ten", "pre-install", "10"),
            hook("nine", "pre-install", "+9"),
            hook("negative", "pre-install", "-10"),
            hook("upgrade", "pre-upgrade"),
            hook("unknown", "pre-install,no-such-event"),
            hook("rollback", "pre-rollback"),
            hook("test", "test"),
          ].join("---\n"),
        );
        const names = (phase: HookPhase) => hooksOf(hooks, phase).map((h) => h.metadata.name);
        expect(objects).toEqual([]);
        expect(names("pre-install")).toEqual(["negative", "a", "b", "not-a-number", "nine", "ten"]);
        expect(names("pre-upgrade")).toEqual(["upgrade"]);
        expect(names("post-delete")).toEqual(["a"]);
        expect(names("post-install")).toEqual([]);
      }),
    { tags: ["unit", "provider:kubernetes", "provider:kubernetes:helmchart", "local"] },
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

  const parserTags = [
    "unit",
    "provider:kubernetes",
    "provider:kubernetes:helmchart",
    "local",
  ] as const;

  const expectScrubbedMessage = (
    result: Result.Result<unknown, { message: string }>,
    secret: string,
    includes: string,
  ) => {
    expect(Result.isFailure(result)).toBe(true);
    if (!Result.isFailure(result)) return;
    expect(result.failure.message).toContain(includes);
    expect(result.failure.message).toContain("<redacted>");
    expect(result.failure.message).not.toContain(secret);
  };

  const expectScrubbedHelmError = (failure: unknown, secret: string) => {
    expect(failure).toBeInstanceOf(HelmError);
    if (!(failure instanceof HelmError)) return;
    expect(failure.message).toContain("<redacted>");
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
        if (Result.isFailure(missingVersion)) {
          expect(missingVersion.failure.message).toContain("ConfigMap");
        }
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
    "scrubs a credential that crosses the diagnostic truncation boundary",
    () =>
      Effect.gen(function* () {
        // JSON is {"token":"<secret>"}; the secret starts at index 10 and
        // continues past the 200-character snippet, so slicing first would
        // leave a prefix that replaceAll cannot match.
        const secret = `boundary-secret-${"Z".repeat(240)}`;
        const result = yield* Effect.result(
          parseRenderedManifests("example", `token: ${secret}\n`, [secret]),
        );
        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure.message).toContain("without apiVersion/kind");
          expect(result.failure.message).toContain("<redacted>");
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

    // kube-proxy's image is already on the node: --version succeeds and an
    // unknown flag fails, so the hooks pull nothing.
    const hookImage = () =>
      kubectl(cluster, [
        "get",
        "daemonset",
        "kube-proxy",
        "--namespace",
        "kube-system",
        "--output",
        "jsonpath={.spec.template.spec.containers[0].image}",
      ]);

    interface HookValues {
      image: string;
      payload?: string | Redacted.Redacted<string>;
      migrate?: "succeed" | "fail" | "hang";
      widgets?: boolean;
    }
    const hookChart = (namespace: string, values: HookValues, timeout?: Duration.Input) =>
      Kubernetes.HelmChart("Hooked", {
        cluster: cluster.connection,
        chart: hookChartDir,
        releaseName: "hooked",
        namespace,
        values: { ...values },
        timeout,
      });

    /** Run `use` in a fresh namespace the chart doesn't manage. */
    const withNamespace = <A, E, R>(name: string, use: Effect.Effect<A, E, R>) => {
      const remove = kubectl(cluster, ["delete", "namespace", name, "--ignore-not-found"]);
      return remove.pipe(
        Effect.andThen(kubectl(cluster, ["create", "namespace", name])),
        Effect.andThen(use),
        Effect.ensuring(Effect.ignore(remove)),
      );
    };

    const uidOf = (kind: string, name: string, namespace: string) =>
      kubectlGet(cluster, [kind, name, "--namespace", namespace]).pipe(
        Effect.map((object) => object?.metadata.uid as string | undefined),
      );

    const failureOf = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.exit(effect).pipe(
        Effect.map((exit) => (Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "succeeded")),
      );

    test.provider(
      "leaves the same objects as the helm CLI after install, upgrade and uninstall",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();
          const image = yield* hookImage();
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
          const objectsIn = (namespace: string) =>
            Effect.forEach(
              // A Job's own Pods have generated names, so leave them out.
              [["configmap,job"], ["pod", "--selector", "!batch.kubernetes.io/job-name"]],
              (query) =>
                kubectl(cluster, [
                  "get",
                  ...query,
                  "--namespace",
                  namespace,
                  "--output",
                  'jsonpath={range .items[*]}{.kind}/{.metadata.name}={.data.payload}{"\\n"}{end}',
                ]),
            ).pipe(Effect.map((out) => out.join("").trim().split("\n").sort()));
          const crd = kubectlGet(cluster, ["crd", "widgets.hooks.alchemy.test"]);

          const alchemy = yield* withNamespace(
            "alchemy-hooks",
            Effect.gen(function* () {
              const namespace = "alchemy-hooks";
              // The pre-install Widget needs the CRD from the chart's crds/.
              expect(yield* crd).toBe(undefined);
              yield* stack.deploy(hookChart(namespace, { image, payload: "one", widgets: true }));
              const installed = yield* objectsIn(namespace);
              for (const widget of ["from-hook", "ordinary"]) {
                expect(yield* uidOf("widget", widget, namespace)).toBeDefined();
              }

              // z-prepare, migrate, a-verify: by weight, one at a time.
              const jobs = yield* Effect.forEach(["z-prepare", "migrate", "a-verify"], (name) =>
                kubectlGet(cluster, ["job", name, "--namespace", namespace]),
              );
              expect(jobs.map((job) => job.status.succeeded)).toEqual([1, 1, 1]);
              for (const [index, job] of jobs.slice(1).entries()) {
                expect(
                  Date.parse(job.metadata.creationTimestamp) >=
                    Date.parse(jobs[index].status.completionTime),
                ).toBe(true);
              }

              yield* stack.deploy(hookChart(namespace, { image, payload: "two", widgets: true }));
              const upgraded = yield* objectsIn(namespace);
              yield* stack.destroy();
              const uninstalled = yield* objectsIn(namespace);
              expect(yield* crd).toBe(undefined);

              // Helm leaves finished hooks behind, and so does a destroy. The
              // next install replaces them.
              yield* stack.deploy(hookChart(namespace, { image, payload: "one" }));
              yield* stack.destroy();
              return { installed, upgraded, uninstalled };
            }),
          );

          const helm = yield* withNamespace(
            "helm-hooks",
            Effect.gen(function* () {
              const namespace = "helm-hooks";
              const run = (args: string[]) =>
                spawner
                  .string(
                    ChildProcess.make(
                      "helm",
                      [
                        ...args,
                        "--namespace",
                        namespace,
                        "--kube-context",
                        cluster.context,
                        ...(cluster.kubeconfig ? ["--kubeconfig", cluster.kubeconfig] : []),
                      ],
                      { extendEnv: true },
                    ),
                  )
                  .pipe(Effect.andThen(objectsIn(namespace)));
              const values = ["--set", `image=${image}`, "--set", "widgets=true"];
              const installed = yield* run([
                "install",
                "hooked",
                hookChartDir,
                ...values,
                "--set",
                "payload=one",
              ]);
              const upgraded = yield* run([
                "upgrade",
                "hooked",
                hookChartDir,
                ...values,
                "--set",
                "payload=two",
              ]);
              const uninstalled = yield* run(["uninstall", "hooked"]);
              return { installed, upgraded, uninstalled };
            }),
          ).pipe(
            Effect.ensuring(
              Effect.ignore(
                kubectl(cluster, [
                  "delete",
                  "crd",
                  "widgets.hooks.alchemy.test",
                  "--ignore-not-found",
                ]),
              ),
            ),
          );

          expect(alchemy).toEqual(helm);
          expect(alchemy.installed).toContain("Job/migrate=");
          expect(alchemy.installed).toContain("ConfigMap/app=one");
          expect(alchemy.upgraded).toContain("ConfigMap/app=two");
          expect(alchemy.uninstalled).toContain("ConfigMap/after-delete=two");
        }),
      { timeout: 300_000 },
    );

    test.provider(
      "a failed hook fails the deploy, and the next deploy runs the hooks again",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();
          const image = yield* hookImage();
          const namespace = "hook-failure";
          yield* withNamespace(
            namespace,
            Effect.gen(function* () {
              const deploy = (payload: string, migrate: HookValues["migrate"]) =>
                stack.deploy(hookChart(namespace, { image, payload, migrate }));

              expect(yield* failureOf(deploy("one", "fail"))).toContain(
                `Helm pre-install hook Job ${namespace}/migrate failed: `,
              );
              // Nothing after the failed hook ran, and hook-succeeded still applies.
              expect(yield* uidOf("configmap", "app", namespace)).toBe(undefined);
              expect(yield* uidOf("job", "a-verify", namespace)).toBe(undefined);
              expect(yield* uidOf("configmap", "settings", namespace)).toBe(undefined);
              const prepared = yield* uidOf("job", "z-prepare", namespace);
              const failed = yield* uidOf("job", "migrate", namespace);
              expect(prepared).toBeDefined();
              expect(failed).toBeDefined();

              // The same inputs again: a new attempt, not the old result.
              expect(yield* failureOf(deploy("one", "fail"))).toContain("migrate failed");
              expect(yield* uidOf("job", "z-prepare", namespace)).not.toBe(prepared);
              expect(yield* uidOf("job", "migrate", namespace)).not.toBe(failed);

              yield* deploy("one", "succeed");
              expect((yield* readConfigMap("app", namespace)).data.payload).toBe("one");

              expect(yield* failureOf(deploy("two", "fail"))).toContain(
                `Helm pre-upgrade hook Job ${namespace}/migrate failed: `,
              );
              expect((yield* readConfigMap("app", namespace)).data.payload).toBe("one");
              yield* deploy("two", "succeed");
              expect((yield* readConfigMap("app", namespace)).data.payload).toBe("two");
              yield* stack.destroy();
            }),
          );
        }),
      { timeout: 300_000 },
    );

    test.provider(
      "a hook that outlasts `timeout` fails the deploy, and one never replaces a foreign object",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();
          const image = yield* hookImage();
          const namespace = "hook-refusals";
          yield* withNamespace(
            namespace,
            Effect.gen(function* () {
              expect(
                yield* failureOf(
                  stack.deploy(hookChart(namespace, { image, migrate: "hang" }, "10 seconds")),
                ),
              ).toContain(`Helm pre-install hook Job ${namespace}/migrate didn't finish in time`);

              yield* kubectl(cluster, ["delete", "job", "migrate", "--namespace", namespace]);
              yield* kubectl(cluster, [
                "create",
                "job",
                "migrate",
                "--namespace",
                namespace,
                "--image",
                image,
                "--",
                "/usr/local/bin/kube-proxy",
                "--version",
              ]);
              const foreign = yield* uidOf("job", "migrate", namespace);
              expect(yield* failureOf(stack.deploy(hookChart(namespace, { image })))).toContain(
                `Job ${namespace}/migrate would replace an object this chart didn't create`,
              );
              expect(yield* uidOf("job", "migrate", namespace)).toBe(foreign);
              yield* stack.destroy();
            }),
          );
        }),
      { timeout: 180_000 },
    );

    test.provider(
      "hooks run only when the chart changes, and a destroy finishes without its namespace",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();
          const image = yield* hookImage();
          const namespace = "hook-changes";
          const migrated = uidOf("job", "migrate", namespace);
          const chart = (payload: string, timeout?: Duration.Input) =>
            Kubernetes.HelmChart("Hooked", {
              cluster: cluster.connection,
              chart: hookChartDir,
              releaseName: "hooked",
              namespace,
              createNamespace: true,
              values: { image, payload: Redacted.make(payload) },
              timeout,
            });

          const installed = yield* stack.deploy(chart("one"));
          expect(Redacted.isRedacted(installed.deleteHooks)).toBe(true);
          expect(installed.objects.map((object) => object.name).sort()).toEqual([
            "app",
            "hook-changes",
            "widgets.hooks.alchemy.test",
          ]);
          const first = yield* migrated;
          expect(first).toBeDefined();

          // Neither a new timeout nor a drift repair changes the chart.
          yield* stack.deploy(chart("one", "3 minutes"));
          yield* kubectl(cluster, ["delete", "configmap", "app", "--namespace", namespace]);
          yield* Drift.repair({ name: stack.name, stage: stack.stage });
          expect((yield* readConfigMap("app", namespace)).data.payload).toBe("one");
          expect(yield* migrated).toBe(first);

          // The hash can't see a Redacted value, but a new one is a change. An
          // object recreated by hand is still the chart's to update.
          yield* kubectl(cluster, ["delete", "configmap", "app", "--namespace", namespace]);
          yield* kubectl(cluster, ["create", "configmap", "app", "--namespace", namespace]);
          yield* stack.deploy(chart("two"));
          expect((yield* readConfigMap("app", namespace)).data.payload).toBe("two");
          expect(yield* migrated).not.toBe(first);

          yield* kubectl(cluster, ["delete", "namespace", namespace]);
          yield* stack.destroy();
          expect(yield* kubectlGet(cluster, ["namespace", namespace])).toBe(undefined);
          expect(yield* kubectlGet(cluster, ["crd", "widgets.hooks.alchemy.test"])).toBe(undefined);
        }),
      { timeout: 240_000 },
    );
  },
);
