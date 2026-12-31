import { createRequire } from "node:module";
import * as GCP from "@alchemy.run/gcp";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as cloudfunctions from "@distilled.cloud/gcp/cloudfunctions_v2";
import * as iam from "@distilled.cloud/gcp/iam_v1";
import * as pubsub from "@distilled.cloud/gcp/pubsub_v1";
import * as storage from "@distilled.cloud/gcp/storage_v1";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as Path from "effect/Path";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import { cloneFixture } from "../../Cloudflare/Utils/Fixture.ts";
import { jsonStrings } from "../../JsonStrings.ts";
import EffectFunction, { Marker, Pings } from "./fixtures/effect-function.ts";
import InstallFunction from "./fixtures/install-function.ts";

const { test } = Test.make({ providers: GCP.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

class NotReady extends Data.TaggedError("NotReady")<{ status: number }> {}

test.provider.skipIf(!!process.env.FAST)(
  "effect-native function serves fetch with bindings and consumes a topic",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const out = yield* stack.deploy(
        Effect.gen(function* () {
          const fn = yield* EffectFunction;
          const bucket = yield* Marker;
          const topic = yield* Pings;
          // Let the test call the function without an identity token.
          yield* GCP.IAM.Member("PublicInvoker", {
            kind: "run.service",
            name: fn.service.as<string>(),
            role: "roles/run.invoker",
            member: "allUsers",
          });
          return {
            name: fn.name,
            url: fn.url,
            project: fn.project,
            runtime: fn.runtime,
            entryPoint: fn.entryPoint,
            serviceAccount: fn.serviceAccountEmail,
            managed: fn.managedServiceAccount,
            bucket: bucket.bucketName,
            topic: topic.name,
          };
        }),
      );

      expect(out.runtime).toEqual("nodejs26");
      expect(out.entryPoint).toEqual("handler");
      expect(out.managed).toEqual(true);

      // fetch runs the Effect program with its Storage bindings.
      const client = yield* HttpClient.HttpClient;
      const response = yield* client.get(out.url!).pipe(
        Effect.flatMap((response) =>
          response.status === 200
            ? Effect.succeed(response)
            : Effect.fail(new NotReady({ status: response.status })),
        ),
        Effect.retry({
          while: (error) => error._tag === "NotReady",
          schedule: Schedule.spaced("5 seconds"),
          times: 18,
        }),
      );
      const body = (yield* response.json) as { read: string; node: string };
      expect(body.read).toEqual("from-function");
      expect(body.node).toMatch(/^26\./);

      // `env` strings that parse as JSON deploy and read back unchanged
      // (#2269, #2847, #3497).
      const strings = yield* client
        .get(`${out.url}/json-strings`)
        .pipe(Effect.flatMap((response) => response.json));
      expect(strings).toEqual({
        init: { ...jsonStrings, JSON_FALSE_BOOL: false, JSON_NUM_NUMBER: 42 },
        runtime: { ...jsonStrings, JSON_FALSE_BOOL: false, JSON_NUM_NUMBER: 42 },
        env: jsonStrings,
      });

      // A published message is pushed to the function and recorded.
      const published = yield* pubsub.publishProjectsTopics({
        messages: [{ data: btoa("ping!") }],
        topic: out.topic,
      });
      const messageId = published.messageIds?.[0];
      expect(messageId).toEqual(expect.any(String));
      const marker = yield* storage
        .getObjectsMetadata({ bucket: out.bucket, object: `ping-${messageId}.txt` })
        .pipe(
          Effect.map((object) => object.size),
          Effect.catchTag("NotFound", () => Effect.succeed(undefined)),
          Effect.repeat({
            schedule: Schedule.spaced("5 seconds"),
            until: (size) => size !== undefined,
            times: 24,
          }),
        );
      expect(marker).toEqual(5n);

      yield* stack.destroy();

      const gone = yield* cloudfunctions.getProjectsLocationsFunctions({ name: out.name }).pipe(
        Effect.as("found" as const),
        Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
      );
      expect(gone).toEqual("gone");
      const saGone = yield* iam
        .getProjectsServiceAccounts({
          name: `projects/${out.project}/serviceAccounts/${out.serviceAccount}`,
        })
        .pipe(
          Effect.as("found" as const),
          Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
          // IAM reads a just-deleted account back for a few seconds.
          Effect.repeat({
            schedule: Schedule.spaced("3 seconds"),
            until: (status) => status === "gone",
            times: 10,
          }),
        );
      expect(saGone).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: ["provider:gcp", "provider:gcp:cloudfunctions", "live"],
    timeout: 900_000,
  },
);

// An Effect-native function carries its runtime `exports` as an unevaluated
// Effect. The diff must still reach the code hash, so an edit to a module
// the entrypoint imports plans an update even though no prop changed.
test.provider.skipIf(process.env.ALCHEMY_TEST_DEV === "1")(
  "Effect-native function updates when an imported module changes",
  (stack) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* stack.destroy();

      // Edit a temp copy under packages/integration-tests/.tmp, never the
      // checked-in fixture; its imports resolve like the original's.
      const fixtureDir = yield* cloneFixture(
        yield* path.fromFileUrl(new URL("./fixtures/source-change", import.meta.url)),
        {
          prefix: "alchemy-gcp-fn-source-change-",
          tempRoot: yield* path.fromFileUrl(new URL("../../../.tmp", import.meta.url)),
        },
      );
      const fixture = yield* Effect.promise(
        () =>
          import(path.join(fixtureDir, "function.ts")) as Promise<
            typeof import("./fixtures/source-change/function.ts")
          >,
      );
      const declaration = Effect.gen(function* () {
        return yield* fixture.default;
      });

      yield* Effect.gen(function* () {
        const created = yield* stack.deploy(declaration);
        expect((yield* stack.plan(declaration)).resources.SourceChangeFunction?.action).toBe(
          "noop",
        );

        yield* fs.writeFileString(
          path.join(fixtureDir, "marker.ts"),
          'export const sourceChangeMarker = "source-v2";\n',
        );
        expect((yield* stack.plan(declaration)).resources.SourceChangeFunction?.action).toBe(
          "update",
        );

        const updated = yield* stack.deploy(declaration);
        expect(updated.name).toBe(created.name);
        expect(updated.codeHash).not.toBe(created.codeHash);
      }).pipe(Effect.ensuring(fs.remove(fixtureDir, { recursive: true }).pipe(Effect.ignore)));

      yield* stack.destroy();
    }).pipe(logLevel),
  { tags: ["provider:gcp", "provider:gcp:cloudfunctions", "live"], timeout: 900_000 },
);

// `build.install` keeps a package out of the bundle and has the buildpack
// install it at the lockfile's version (#4512).
test.provider.skipIf(!!process.env.FAST)(
  "effect-native function installs build.install packages unbundled",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const declaration = Effect.gen(function* () {
        const fn = yield* InstallFunction;
        yield* GCP.IAM.Member("InstallPublicInvoker", {
          kind: "run.service",
          name: fn.service.as<string>(),
          role: "roles/run.invoker",
          member: "allUsers",
        });
        return { name: fn.name, url: fn.url };
      });
      const out = yield* stack.deploy(declaration);

      const client = yield* HttpClient.HttpClient;
      const response = yield* client.get(out.url!).pipe(
        Effect.flatMap((response) =>
          response.status === 200
            ? Effect.succeed(response)
            : Effect.fail(new NotReady({ status: response.status })),
        ),
        Effect.retry({
          while: (error) => error._tag === "NotReady",
          schedule: Schedule.spaced("5 seconds"),
          times: 18,
        }),
      );
      const body = (yield* response.json) as {
        resolved: string;
        version: string;
        client: string;
        external: boolean;
      };
      const locked = yield* Effect.sync(
        () => (createRequire(import.meta.url)("pg/package.json") as { version: string }).version,
      );
      // Resolves from the installed node_modules, at the lockfile's version.
      expect(body.resolved).toContain("/node_modules/pg/");
      expect(body.version).toEqual(locked);
      expect(body.client).toEqual("function");
      expect(body.external).toBe(true);

      // The resolved install identity is stable across plans.
      expect((yield* stack.plan(declaration)).resources.InstallFunction?.action).toBe("noop");

      yield* stack.destroy();

      const gone = yield* cloudfunctions.getProjectsLocationsFunctions({ name: out.name }).pipe(
        Effect.as("found" as const),
        Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
      );
      expect(gone).toEqual("gone");
    }).pipe(logLevel),
  { tags: ["provider:gcp", "provider:gcp:cloudfunctions", "live"], timeout: 900_000 },
);
