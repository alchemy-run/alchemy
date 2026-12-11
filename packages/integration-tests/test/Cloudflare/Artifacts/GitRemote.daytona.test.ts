import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import * as Daytona from "@alchemy.run/daytona";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as artifacts from "@distilled.cloud/cloudflare/artifacts";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import DaytonaGitSandbox, {
  ARTIFACTS_DAYTONA_REPO,
  ArtifactsGitNamespace,
} from "./fixtures/daytona-git-sandbox.ts";

const ARTIFACTS_ENABLED = process.env.CLOUDFLARE_TEST_ARTIFACTS !== "0";

const { test } = Test.make({
  providers: Layer.mergeAll(Cloudflare.providers(), Daytona.providers()),
});

const tags = ["live", "provider:cloudflare", "provider:cloudflare:artifacts", "provider:daytona"];
const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const getText = (url: string) =>
  HttpClient.get(url).pipe(
    Effect.flatMap((res) =>
      res.status === 200
        ? res.text
        : Effect.flatMap(res.text, (text) => Effect.fail(new Error(`${res.status}: ${text}`))),
    ),
    Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 15 }),
  );

const getJson = <T>(url: string) => getText(url).pipe(Effect.map((text) => JSON.parse(text) as T));

test.provider.skipIf(!!process.env.FAST || !ARTIFACTS_ENABLED)(
  "PushRepo clones, commits, and pushes an Artifacts repository inside a Daytona sandbox",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const ns = yield* ArtifactsGitNamespace;
          const sandbox = yield* DaytonaGitSandbox;
          return { ns, sandbox };
        }),
      );

      const { accountId } = yield* yield* CloudflareEnvironment;

      yield* Effect.acquireUseRelease(
        artifacts
          .createRepo({
            accountId,
            namespace: deployed.ns.namespace,
            name: ARTIFACTS_DAYTONA_REPO,
          })
          .pipe(
            Effect.catchTag("ArtifactsAlreadyExists", () =>
              artifacts.getRepo({
                accountId,
                namespace: deployed.ns.namespace,
                repo: ARTIFACTS_DAYTONA_REPO,
              }),
            ),
          ),
        () =>
          Effect.gen(function* () {
            const base = deployed.sandbox.url!;
            const gitVersion = yield* getText(`${base}/git-version`);
            expect(gitVersion).toContain("git version");

            interface RoundtripResponse {
              readonly remoteUrl: string;
              readonly branch: string;
              readonly remoteRefs: string;
            }

            const roundtrip = yield* getJson<RoundtripResponse>(
              `${base}/roundtrip?branch=agent-daytona-test`,
            );
            expect(roundtrip.remoteUrl).toContain(`${accountId}.artifacts.cloudflare.net`);
            expect(roundtrip.branch).toBe("agent-daytona-test");
            expect(roundtrip.remoteRefs).toContain("refs/heads/agent-daytona-test");
          }),
        () =>
          artifacts
            .deleteRepo({
              accountId,
              namespace: deployed.ns.namespace,
              repo: ARTIFACTS_DAYTONA_REPO,
            })
            .pipe(
              Effect.catchTag("ArtifactsNotFound", () => Effect.void),
              Effect.ignore,
            ),
      );

      yield* stack.destroy();
    }).pipe(logLevel),
  { tags, timeout: 600_000 },
);
