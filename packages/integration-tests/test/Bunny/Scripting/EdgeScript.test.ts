import * as Bunny from "@alchemy.run/bunny";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as core from "@distilled.cloud/bunny/core";
import * as scripting from "@distilled.cloud/bunny/scripting";
import * as Alchemy from "alchemy";
import { adopt } from "alchemy/AdoptPolicy";
import * as Provider from "alchemy/Provider";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import pathe from "pathe";
import { expectedBound } from "../../EnvValues.ts";
import type { EffectBody } from "./fixtures/effect-program.ts";
import EffectApiV2 from "./fixtures/effect-script-v2.ts";
import EffectApi from "./fixtures/effect-script.ts";
import {
  getHeaderUntil,
  getJsonUntil,
  parentScript,
  sha256Hex,
  stageName,
  tags,
  waitUntilScriptGone,
} from "./fixtures/support.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Bunny.providers(),
});

const asyncMain = pathe.resolve(import.meta.dirname, "fixtures/async-script.ts");
const sdkMain = pathe.resolve(import.meta.dirname, "fixtures/sdk-script.ts");
const middlewareMain = pathe.resolve(import.meta.dirname, "fixtures/middleware-script.ts");
const zoneMain = pathe.resolve(import.meta.dirname, "fixtures/zone-script.ts");

/** The async script every step of the lifecycle test deploys. */
const asyncScript = (main: string, apiKey: string) =>
  Bunny.Scripting.EdgeScript("Api", {
    main,
    env: { GREETING: "hello", COUNT: 3, API_KEY: Redacted.make(apiKey) },
  });

/** The environment `fixtures/async-script.ts` is typed with. */
export type AsyncEnv = Bunny.Scripting.InferEnv<ReturnType<typeof asyncScript>>;

const Assets = Bunny.Storage.StorageZone("Assets", {});

/**
 * An async script whose environment takes another resource's output: it is
 * declared inside an Effect, after that resource.
 */
const ZoneApi = Effect.gen(function* () {
  const assets = yield* Assets;
  return yield* Bunny.Scripting.EdgeScript("ZoneApi", {
    main: zoneMain,
    env: { GREETING: "hello", STORAGE_ZONE: assets.name },
  });
});

/** The environment `fixtures/zone-script.ts` is typed with. */
export type ZoneEnv = Bunny.Scripting.InferEnv<typeof ZoneApi>;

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
  "the first request after a first deploy is served by the script, with another resource's output in its env",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { assets, api } = yield* stack.deploy(
        Effect.gen(function* () {
          const assets = yield* Assets;
          const api = yield* ZoneApi;
          return { assets, api };
        }),
      );

      // One request, no retry: the deploy returned once the edge stopped
      // answering bunny.net's placeholder (`200 Hello from <path>`).
      const client = yield* HttpClient.HttpClient;
      const response = yield* client.get(`${api.url}/first`);
      expect(response.status).toEqual(200);
      expect(yield* response.json).toEqual({ greeting: "hello", storageZone: assets.name });
      expect(yield* variablesOf(api.scriptId)).toEqual({
        GREETING: "hello",
        STORAGE_ZONE: assets.name,
      });

      yield* stack.destroy();
      expect(yield* waitUntilScriptGone(api.scriptId)).toEqual("gone");
    }),
  { tags: [...tags, "provider:bunny:storage"], timeout: 120_000 },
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

test.provider(
  "a standalone script without a linked pull zone, replaced when it gets one",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const bare = yield* stack.deploy(
        Bunny.Scripting.EdgeScript("Bare", { main: asyncMain, linkedPullZone: false }),
      );
      expect(bare.scriptType).toEqual("standalone");
      expect(bare.url).toBeUndefined();
      expect(bare.pullZoneId).toBeUndefined();
      expect(bare.pullZoneName).toBeUndefined();
      const fetched = yield* scripting.getEdgeScript({ id: bare.scriptId });
      expect(fetched.ScriptType).toEqual(1);
      expect(fetched.LinkedPullZones ?? []).toEqual([]);
      expect(fetched.CurrentReleaseId).toEqual(bare.releaseId);

      const plan = yield* stack.plan(
        Bunny.Scripting.EdgeScript("Bare", { main: asyncMain, linkedPullZone: false }),
      );
      expect(Object.values(plan.resources).map((node) => node.action)).toEqual(["noop"]);

      // bunny.net links a pull zone only when it creates the script.
      const linked = yield* stack.deploy(Bunny.Scripting.EdgeScript("Bare", { main: asyncMain }));
      expect(linked.scriptId).not.toEqual(bare.scriptId);
      expect(linked.url).toMatch(/^https:\/\/[a-z0-9-]+\.bunny\.run$/);
      expect(linked.pullZoneId).toEqual(expect.any(Number));
      expect(yield* waitUntilScriptGone(bare.scriptId)).toEqual("gone");

      yield* stack.destroy();
      expect(yield* waitUntilScriptGone(linked.scriptId)).toEqual("gone");
      expect(yield* waitUntilPullZoneGone(linked.pullZoneId ?? 0)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "a middleware script attached to a pull zone acts on its requests",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const site = (attached: boolean) =>
        Effect.gen(function* () {
          const middleware = yield* Bunny.Scripting.EdgeScript("Headers", {
            scriptType: "middleware",
            main: middlewareMain,
          });
          const zone = yield* Bunny.CDN.PullZone("Site", {
            originUrl: "https://example.com",
            ...(attached ? { middlewareScriptId: middleware.scriptId } : {}),
          });
          return { middleware, zone };
        });

      const { middleware, zone } = yield* stack.deploy(site(true));
      const attached = yield* core.getPullZone({ id: zone.pullZoneId });
      expect(attached.MiddlewareScriptId).toEqual(middleware.scriptId);

      // The script's `onOriginResponse` hook marks what the zone serves.
      expect(yield* getHeaderUntil(`${zone.url}/`, "x-alchemy-middleware", "on")).toEqual("on");

      const plan = yield* stack.plan(site(true));
      expect(Object.values(plan.resources).map((node) => node.action)).toEqual(["noop", "noop"]);

      // Leaving the prop out detaches the script, in place.
      const detached = yield* stack.deploy(site(false));
      expect(detached.zone.pullZoneId).toEqual(zone.pullZoneId);
      expect(detached.middleware.scriptId).toEqual(middleware.scriptId);
      const bare = yield* core.getPullZone({ id: zone.pullZoneId });
      expect(bare.MiddlewareScriptId ?? null).toBeNull();

      yield* stack.destroy();
      expect(yield* waitUntilScriptGone(middleware.scriptId)).toEqual("gone");
      expect(yield* waitUntilPullZoneGone(zone.pullZoneId)).toEqual("gone");
    }),
  { tags: [...tags, "provider:bunny:cdn"], timeout: 120_000 },
);

test.provider(
  "a script that already exists is looked up without managing it, and adopted only on request",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = stageName(stack.stage, "foreign-script");
      // A script this stack didn't create.
      const foreign = yield* parentScript(name);
      const foreignCode = yield* scripting.getEdgeScriptCode({ id: foreign.scriptId });

      // Declared under its name with no prior state, it is someone else's.
      const refused = yield* stack
        .deploy(Bunny.Scripting.EdgeScript("Foreign", { name, main: asyncMain }))
        .pipe(Effect.result);
      expect(Result.isFailure(refused)).toEqual(true);
      const untouched = yield* scripting.getEdgeScriptCode({ id: foreign.scriptId });
      expect(untouched.Code).toEqual(foreignCode.Code);

      // A lookup, by name or by id, references it: a variable can be added
      // to it, and removing the variable leaves the script.
      const viaLookup = yield* stack.deploy(
        Effect.gen(function* () {
          const byName = Bunny.Scripting.EdgeScript.lookup({ name });
          const byId = Bunny.Scripting.EdgeScript.lookup({ scriptId: foreign.scriptId });
          const variable = yield* Bunny.Scripting.Variable("ViaLookup", {
            scriptId: byName.scriptId,
            name: "SALUTATION",
            value: "looked-up",
          });
          return { variable, url: byId.url, scriptType: byId.scriptType, name: byId.name };
        }),
      );
      expect(viaLookup.variable.scriptId).toEqual(foreign.scriptId);
      expect(viaLookup.url).toEqual(foreign.url);
      expect(viaLookup.scriptType).toEqual("standalone");
      expect(viaLookup.name).toEqual(name);
      expect(yield* variablesOf(foreign.scriptId)).toEqual({ SALUTATION: "looked-up" });

      // Adopting takes the script over and syncs it to the props: the
      // variable the stack no longer declares goes, and the code is replaced.
      const adopted = yield* stack.deploy(
        Bunny.Scripting.EdgeScript("Foreign", {
          name,
          main: asyncMain,
          env: { GREETING: "adopted" },
        }).pipe(adopt(true)),
      );
      expect(adopted.scriptId).toEqual(foreign.scriptId);
      expect(adopted.url).toEqual(foreign.url);
      expect(yield* variablesOf(foreign.scriptId)).toEqual({ GREETING: "adopted" });
      const release = yield* scripting.getActiveEdgeScriptRelease({ id: foreign.scriptId });
      expect(yield* sha256Hex(release.Code ?? "")).toEqual(adopted.codeHash);
      expect(release.Code).not.toEqual(foreignCode.Code);

      yield* stack.destroy();
      expect(yield* waitUntilScriptGone(foreign.scriptId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

// ---------------------------------------------------------------------------
// Effect form
// ---------------------------------------------------------------------------

/**
 * The value `fixtures/effect-program.ts` reads with `Config` during
 * Construction, layered over the ambient provider: the harness snapshots
 * `process.env` when the test starts.
 */
const withMode =
  (mode: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const ambient = yield* ConfigProvider.ConfigProvider;
      return yield* effect.pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.orElse(ConfigProvider.fromUnknown({ EFFECT_SCRIPT_MODE: mode }), ambient),
        ),
      );
    });

const EffectStack = Alchemy.Stack(
  "BunnyEffectScriptFixture",
  { providers: Bunny.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const api = yield* EffectApi;
    return { url: api.url.as<string>() };
  }).pipe(withMode("mode-one")),
);

const effectStack = beforeAll(deploy(EffectStack), { timeout: 120_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(EffectStack), { timeout: 60_000 });

test(
  "an Effect script serves fetch with its variable, secret, Config and bound values",
  Effect.gen(function* () {
    const { url } = yield* effectStack;
    const body = yield* getJsonUntil<EffectBody>(`${url}/`, (body) => body.version === "v1");
    expect(body.mode).toEqual("mode-one");
    expect(body.greeting).toEqual("hello");
    expect(body.apiKeyDigest).toEqual(yield* sha256Hex("secret-one"));
    // What a binding binds through the runtime context reads back as it was
    // bound: a plain value verbatim, a secret as a `Redacted`.
    expect(body.bound).toEqual(expectedBound);
  }),
  { tags, timeout: 90_000 },
);

test(
  "a request's finalizer runs once its response is written",
  Effect.gen(function* () {
    const { url } = yield* effectStack;
    // Each request adds a finalizer that waits, then counts in its isolate:
    // the response doesn't wait for it, and a later request to the same
    // isolate sees the count.
    const body = yield* getJsonUntil<EffectBody>(
      `${url}/?finalizer`,
      (body) => body.finalized >= 1,
    );
    expect(body.finalized).toBeGreaterThanOrEqual(1);
  }),
  { tags, timeout: 90_000 },
);

test.provider(
  "update an Effect script's code and environment in place",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const v1 = Effect.gen(function* () {
        return yield* EffectApi;
      }).pipe(withMode("mode-one"));
      const v2 = (mode: string) =>
        Effect.gen(function* () {
          return yield* EffectApiV2;
        }).pipe(withMode(mode));

      const created = yield* stack.deploy(v1);
      expect(created.scriptType).toEqual("standalone");
      const first = yield* getJsonUntil<EffectBody>(
        `${created.url}/?step=1`,
        (body) => body.version === "v1",
      );
      expect(first.greeting).toEqual("hello");
      expect(first.mode).toEqual("mode-one");

      // A plain value is a variable; a `Redacted` one, and every `Config` read
      // in Construction, is a secret.
      expect(yield* variablesOf(created.scriptId)).toEqual({
        GREETING: "hello",
        ENV_BOUND_PLAIN: "my-queue",
      });
      expect(yield* secretNamesOf(created.scriptId)).toEqual([
        "API_KEY",
        "EFFECT_SCRIPT_MODE",
        "ENV_BOUND_SECRET",
      ]);

      // The bundle carries the Effect runtime, well inside bunny.net's 10 MB.
      const release = yield* scripting.getActiveEdgeScriptRelease({ id: created.scriptId });
      const bytes = new TextEncoder().encode(release.Code ?? "").byteLength;
      expect(bytes).toBeGreaterThan(100_000);
      expect(bytes).toBeLessThan(2 * 1024 * 1024);

      // An unchanged redeploy plans nothing.
      const plan = yield* stack.plan(v1);
      expect(Object.values(plan.resources).map((node) => node.action)).toEqual(["noop"]);

      // New code, a changed variable, a changed secret and a changed
      // `Config` value: one update, one release.
      const updated = yield* stack.deploy(v2("mode-two"));
      expect(updated.scriptId).toEqual(created.scriptId);
      expect(updated.url).toEqual(created.url);
      expect(updated.codeHash).not.toEqual(created.codeHash);
      expect(updated.releaseId).not.toEqual(created.releaseId);
      const digestTwo = yield* sha256Hex("secret-two");
      const second = yield* getJsonUntil<EffectBody>(
        `${created.url}/?step=2`,
        (body) =>
          body.version === "v2" &&
          body.greeting === "bonjour" &&
          body.apiKeyDigest === digestTwo &&
          body.mode === "mode-two",
      );
      expect(second.bound).toEqual(expectedBound);
      expect(yield* variablesOf(created.scriptId)).toEqual({
        GREETING: "bonjour",
        ENV_BOUND_PLAIN: "my-queue",
      });
      expect(yield* secretNamesOf(created.scriptId)).toEqual([
        "API_KEY",
        "EFFECT_SCRIPT_MODE",
        "ENV_BOUND_SECRET",
      ]);

      yield* stack.destroy();
      expect(yield* waitUntilScriptGone(created.scriptId)).toEqual("gone");
      expect(yield* waitUntilPullZoneGone(created.pullZoneId ?? 0)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);
