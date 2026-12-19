import * as Bunny from "@alchemy.run/bunny";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as core from "@distilled.cloud/bunny/core";
import * as scripting from "@distilled.cloud/bunny/scripting";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import pathe from "pathe";
import {
  getJsonUntil,
  sha256Hex,
  stageName,
  tags,
  waitUntilScriptGone,
} from "./fixtures/support.ts";

const { test } = Test.make({ providers: Bunny.providers() });

const asyncMain = pathe.resolve(import.meta.dirname, "fixtures/async-script.ts");
const sdkMain = pathe.resolve(import.meta.dirname, "fixtures/sdk-script.ts");
const middlewareMain = pathe.resolve(import.meta.dirname, "fixtures/middleware-script.ts");

/** The async script every step of the lifecycle test deploys. */
const asyncScript = (main: string, apiKey: string) =>
  Bunny.Scripting.EdgeScript("Api", {
    main,
    env: { GREETING: "hello", COUNT: 3, API_KEY: Redacted.make(apiKey) },
  });

/** The environment `fixtures/async-script.ts` is typed with. */
export type AsyncEnv = Bunny.Scripting.InferEnv<ReturnType<typeof asyncScript>>;

interface AsyncBody {
  version: string;
  greeting: string | null;
  count: string | null;
  apiKeyDigest: string | null;
}

const waitUntilPullZoneGone = (id: number) =>
  core.getPullZone({ id }).pipe(
    Effect.map(() => "found" as const),
    Effect.catchTag("PullZoneNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

const variablesOf = (id: number) =>
  scripting
    .getEdgeScript({ id })
    .pipe(
      Effect.map((script) =>
        Object.fromEntries(
          (script.EdgeScriptVariables ?? []).map((variable) => [
            variable.Name,
            variable.DefaultValue,
          ]),
        ),
      ),
    );

const secretNamesOf = (id: number) =>
  scripting
    .listEdgeScriptSecrets({ id })
    .pipe(Effect.map((response) => (response.Secrets ?? []).map((secret) => secret.Name).sort()));

test.provider(
  "deploy an async script, update its code and environment, rename and delete it",
  (stack) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      // A copy of the fixture the test can edit, so a code change is seen
      // with the props unchanged.
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-bunny-script-" });
      const main = path.join(dir, "handler.ts");
      const source = yield* fs.readFileString(asyncMain);
      yield* fs.writeFileString(main, source);

      yield* stack.destroy();

      const created = yield* stack.deploy(asyncScript(main, "secret-one"));
      expect(created.scriptId).toEqual(expect.any(Number));
      expect(created.scriptType).toEqual("standalone");
      expect(created.url).toMatch(/^https:\/\/[a-z0-9-]+\.bunny\.run$/);
      expect(created.pullZoneId).toEqual(expect.any(Number));
      expect(created.releaseId).toEqual(expect.any(Number));
      expect(created.codeHash).toMatch(/^[0-9a-f]{64}$/);
      expect(Redacted.value(created.deploymentKey).length).toBeGreaterThan(10);

      const fetched = yield* scripting.getEdgeScript({ id: created.scriptId });
      expect(fetched.Name).toEqual(created.name);
      expect(fetched.ScriptType).toEqual(1);
      expect(fetched.CurrentReleaseId).toEqual(created.releaseId);
      expect(fetched.LinkedPullZones?.map((zone) => zone.Id)).toEqual([created.pullZoneId]);
      expect(yield* variablesOf(created.scriptId)).toEqual({ GREETING: "hello", COUNT: "3" });
      expect(yield* secretNamesOf(created.scriptId)).toEqual(["API_KEY"]);
      const release = yield* scripting.getActiveEdgeScriptRelease({ id: created.scriptId });
      expect(release.Id).toEqual(created.releaseId);
      expect(release.Status).toEqual(1);
      expect(yield* sha256Hex(release.Code ?? "")).toEqual(created.codeHash);

      // The provider's list finds it by its generated name.
      const provider = yield* Provider.findProvider(Bunny.Scripting.EdgeScript);
      const listed = yield* provider.list();
      expect(listed.find((script) => script.scriptId === created.scriptId)?.url).toEqual(
        created.url,
      );

      const digestOne = yield* sha256Hex("secret-one");
      const first = yield* getJsonUntil<AsyncBody>(
        `${created.url}/?step=1`,
        (body) => body.version === "v1" && body.apiKeyDigest === digestOne,
      );
      expect(first).toEqual({
        version: "v1",
        greeting: "hello",
        count: "3",
        apiKeyDigest: digestOne,
      });

      // An unchanged redeploy plans nothing.
      const plan = yield* stack.plan(asyncScript(main, "secret-one"));
      expect(Object.values(plan.resources).map((node) => node.action)).toEqual(["noop"]);

      // New code under the same props: a new release, in place.
      yield* fs.writeFileString(main, source.replace('"v1"', '"v2"'));
      const recoded = yield* stack.deploy(asyncScript(main, "secret-one"));
      expect(recoded.scriptId).toEqual(created.scriptId);
      expect(recoded.url).toEqual(created.url);
      expect(recoded.codeHash).not.toEqual(created.codeHash);
      expect(recoded.releaseId).not.toEqual(created.releaseId);
      const second = yield* getJsonUntil<AsyncBody>(
        `${created.url}/?step=2`,
        (body) => body.version === "v2",
      );
      expect(second.greeting).toEqual("hello");

      // A changed variable, a changed secret and a dropped variable apply in
      // place, and a release makes the running script pick them up.
      const reconfigured = yield* stack.deploy(
        Bunny.Scripting.EdgeScript("Api", {
          main,
          env: { GREETING: "bonjour", API_KEY: Redacted.make("secret-two") },
        }),
      );
      expect(reconfigured.scriptId).toEqual(created.scriptId);
      expect(reconfigured.releaseId).not.toEqual(recoded.releaseId);
      expect(reconfigured.codeHash).toEqual(recoded.codeHash);
      expect(reconfigured.secretHashes).not.toEqual(recoded.secretHashes);
      expect(yield* variablesOf(created.scriptId)).toEqual({ GREETING: "bonjour" });
      expect(yield* secretNamesOf(created.scriptId)).toEqual(["API_KEY"]);
      const digestTwo = yield* sha256Hex("secret-two");
      const third = yield* getJsonUntil<AsyncBody>(
        `${created.url}/?step=3`,
        (body) => body.greeting === "bonjour" && body.apiKeyDigest === digestTwo,
      );
      expect(third).toEqual({
        version: "v2",
        greeting: "bonjour",
        count: null,
        apiKeyDigest: digestTwo,
      });

      // A secret that becomes a variable, and a rename, both in place.
      const name = stageName(stack.stage, "renamed-script");
      const renamed = yield* stack.deploy(
        Bunny.Scripting.EdgeScript("Api", {
          name,
          main,
          env: { GREETING: "bonjour", API_KEY: "plain" },
        }),
      );
      expect(renamed.scriptId).toEqual(created.scriptId);
      expect(renamed.name).toEqual(name);
      expect(renamed.url).toEqual(created.url);
      expect(renamed.secretHashes).toEqual({});
      const refetched = yield* scripting.getEdgeScript({ id: created.scriptId });
      expect(refetched.Name).toEqual(name);
      expect(yield* variablesOf(created.scriptId)).toEqual({
        GREETING: "bonjour",
        API_KEY: "plain",
      });
      expect(yield* secretNamesOf(created.scriptId)).toEqual([]);

      yield* stack.destroy();
      expect(yield* waitUntilScriptGone(created.scriptId)).toEqual("gone");
      expect(yield* waitUntilPullZoneGone(created.pullZoneId ?? 0)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "replace when the script type changes",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // A script that registers itself through bunny.net's SDK.
      const standalone = yield* stack.deploy(
        Bunny.Scripting.EdgeScript("Typed", { main: sdkMain, env: { GREETING: "hello" } }),
      );
      expect(standalone.scriptType).toEqual("standalone");
      const served = yield* getJsonUntil<{ shape: string; greeting: string | null }>(
        `${standalone.url}/?step=1`,
        (body) => body.shape === "sdk" && body.greeting === "hello",
      );
      expect(served.shape).toEqual("sdk");

      const middleware = yield* stack.deploy(
        Bunny.Scripting.EdgeScript("Typed", { scriptType: "middleware", main: middlewareMain }),
      );
      expect(middleware.scriptId).not.toEqual(standalone.scriptId);
      expect(middleware.scriptType).toEqual("middleware");
      expect(middleware.url).toBeUndefined();
      expect(middleware.pullZoneId).toBeUndefined();
      expect(yield* waitUntilScriptGone(standalone.scriptId)).toEqual("gone");
      expect(yield* waitUntilPullZoneGone(standalone.pullZoneId ?? 0)).toEqual("gone");

      const fetched = yield* scripting.getEdgeScript({ id: middleware.scriptId });
      expect(fetched.ScriptType).toEqual(2);
      expect(fetched.LinkedPullZones ?? []).toEqual([]);
      expect(yield* variablesOf(middleware.scriptId)).toEqual({});
      const release = yield* scripting.getActiveEdgeScriptRelease({ id: middleware.scriptId });
      expect(release.Id).toEqual(middleware.releaseId);
      expect(release.Code).toContain("registerMiddlewares");
      expect(release.Code).toContain("x-alchemy-middleware");

      yield* stack.destroy();
      expect(yield* waitUntilScriptGone(middleware.scriptId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);
