import * as AWS from "@alchemy.run/aws";
import * as Rivet from "@alchemy.run/rivet";
import * as RivetCloud from "@alchemy.run/rivet/Cloud";
import { CredentialsLive } from "@alchemy.run/rivet/Cloud/CredentialsLive";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { cacheUntilExpiry, CREDENTIAL_REFRESH_WINDOW } from "alchemy/Auth/CredentialsCache";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as Provider from "alchemy/Provider";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import { conformanceTests, waitForReady } from "../Cloudflare/Workers/conformance/spec.ts";
import { CounterLive } from "./fixtures/cloud-pool/counter-live.ts";
import Front from "./fixtures/cloud-pool/front.ts";
import { expectDurableStream } from "./fixtures/durable-stream-check.ts";

const testOptions = { providers: Layer.mergeAll(AWS.providers(), Rivet.providers()) };
const { test, beforeAll, afterAll } = Test.make(testOptions);
// File-backed scratch state: the leading `destroy()` drains whatever a
// previous (interrupted or NO_DESTROY) run left behind.
const sharedStack = Core.scratchStack(testOptions, "RivetCloudPoolConformance", import.meta.url);

let baseUrl = "";

// The engine conformance spec, run against Rivet Durable Objects on nodes
// Rivet Cloud runs (a RivetCloud.Pool), called from a Lambda. Each deploy
// that changes the node program builds an image with the local docker CLI
// and uploads it, and Rivet takes minutes to prepare it. Deploys sign in with the RivetCloud profile
// (`alchemy profile edit --add RivetCloud`) or RIVET_CLOUD_TOKEN and
// RIVET_CLOUD_CLUSTER.
// Skipped: since 2026-11-29 Rivet Cloud's `GET /v2/clusters/{cluster}` no
// longer returns `admin_token`, so the cluster yields
// `ClusterAdminTokenUnavailable` ("Rivet Cloud cluster 'alchemy' gave this
// credential no admin token.") and no pool or namespace can be created.
describe.skip(
  "Rivet Cloud (RivetCloud.Pool)",
  { tags: ["provider:rivet", "provider:rivet:cloud", "provider:aws", "live"] },
  () => {
    beforeAll(
      Effect.gen(function* () {
        // NO_DESTROY keeps the stack between runs, so iterate on it.
        if (!process.env.NO_DESTROY) yield* sharedStack.destroy();
        const { url } = yield* sharedStack.deploy(
          Effect.gen(function* () {
            const front = yield* Front;
            return { url: front.functionUrl };
          }).pipe(Effect.provide(CounterLive)),
        );
        expect(url).toBeTruthy();
        baseUrl = String(url).replace(/\/+$/, "");
        yield* waitForReady(baseUrl, { attempts: 40, base: "3 seconds" });
      }),
      { timeout: 1_200_000 },
    );

    afterAll.skipIf(!!process.env.NO_DESTROY)(sharedStack.destroy(), { timeout: 900_000 });

    conformanceTests(test, { baseUrl: () => baseUrl, kind: "live" });
    test(
      "Durable Streams: the front appends to and reads a stream on its cloud's Services pool",
      Effect.suspend(() => expectDurableStream(baseUrl)),
      { timeout: 180_000 },
    );
  },
);

/** How long a session is handed out for, and how long its token works. */
const SESSION_REUSED = Duration.seconds(10);
const SESSION_LIFETIME = Duration.seconds(30);

/** Every session handed out, to show the deploy outlived the first. */
const sessions: Array<RivetCloud.RivetCloudCredentials> = [];

/**
 * The profile's real credentials as sign-in sessions that last 30 seconds
 * instead of 15 minutes: past that, a session's token is one the Cloud API
 * answers with HTTP 401. The cache in front is the one a sign-in goes through.
 */
const ShortSessions = Layer.effect(
  RivetCloud.Credentials,
  Effect.gen(function* () {
    const real = yield* RivetCloud.Credentials;
    const clock = yield* Clock.Clock;
    return yield* cacheUntilExpiry(
      Effect.gen(function* () {
        const { token, cluster, organization } = yield* real;
        const now = yield* Clock.currentTimeMillis;
        const endsAt = now + Duration.toMillis(SESSION_LIFETIME);
        const session: RivetCloud.RivetCloudCredentials = {
          get token() {
            return clock.currentTimeMillisUnsafe() < endsAt ? token : Redacted.make("expired");
          },
          cluster,
          organization,
          // The cache asks for a new session this window ahead of the expiry.
          expires: now + Duration.toMillis(Duration.sum(CREDENTIAL_REFRESH_WINDOW, SESSION_REUSED)),
          source: "login",
        };
        sessions.push(session);
        return session;
      }),
      (session) => session.expires,
    );
  }),
).pipe(Layer.provide(CredentialsLive));

const shortSessionProviders = Layer.effect(
  Rivet.Providers,
  Provider.collection([RivetCloud.RunnerPool]),
).pipe(
  Layer.provide(RivetCloud.RunnerPoolProvider()),
  Layer.provide(FetchHttpClient.layer),
  Layer.provideMerge(ShortSessions),
  Layer.provideMerge(RivetCloud.RivetCloudAuth),
  Layer.provideMerge(ProfileStoreLive),
  Layer.provideMerge(CredentialsStoreLive),
  Layer.orDie,
);

const { test: shortSessionTest } = Test.make({ providers: shortSessionProviders });

describe(
  "Rivet Cloud (RivetCloud.RunnerPool)",
  { tags: ["provider:rivet", "provider:rivet:cloud", "live"] },
  () => {
    // Rivet takes minutes to prepare a build, roll it out and let go of it.
    // Regression for #3680: each wait kept the token it started with.
    shortSessionTest.provider.skipIf(!!process.env.FAST)(
      "a deploy and a destroy outlive the sign-in session they started with",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const { cluster } = yield* yield* RivetCloud.Credentials;
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const main = path.join(yield* fs.makeTempDirectoryScoped(), "node.mjs");
          yield* fs.writeFileString(
            main,
            `Bun.serve({ port: process.env.PORT ?? 8080, fetch: () => new Response("ok") });\n`,
          );

          sessions.length = 0;
          const pool = yield* stack.deploy(
            RivetCloud.RunnerPool("Nodes", { cluster, main, env: {} }),
          );
          expect(sessions.length).toBeGreaterThan(1);

          // The first session's token really is dead: the Cloud API refuses it.
          const refused = yield* RivetCloud.getCluster(sessions[0]!, cluster).pipe(Effect.flip);
          expect(refused).toMatchObject({ _tag: "RivetCloud.ApiError", status: 401 });

          const live = yield* RivetCloud.getRunnerPool(
            yield* yield* RivetCloud.Credentials,
            cluster,
            pool.region,
            pool.name,
          );
          expect(live.build_id).toBe(pool.buildId);
          expect(live.status.state).toBe("ready");

          sessions.length = 0;
          yield* stack.destroy();
          expect(sessions.length).toBeGreaterThan(1);

          const auth = yield* yield* RivetCloud.Credentials;
          const gone = yield* RivetCloud.getRunnerPool(auth, cluster, pool.region, pool.name).pipe(
            Effect.flip,
          );
          expect(gone._tag).toBe("RivetCloud.NotFound");
          const builds = yield* RivetCloud.listBuilds(auth, cluster);
          expect(
            builds.filter((b) => b.build_id === pool.buildId && b.status !== "deleting"),
          ).toEqual([]);
        }).pipe(Effect.scoped),
      // A cluster runs one runner pool.
      { timeout: 1_200_000, exclusive: "rivet-cloud:runner-pool" },
    );
  },
);
