import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as artifacts from "@distilled.cloud/cloudflare/unstable/artifacts";
import { destroy } from "alchemy/RemovalPolicy";
import type { GitRemote } from "alchemy/Util/GitRemote";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcess from "effect/process/ChildProcess";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import ArtifactsPushWorker, { PushedRepo } from "./fixtures/push-worker.ts";

/** Set to `0` on an account without Artifacts, as for `Binding.test.ts`. */
const ARTIFACTS_ENABLED = process.env.CLOUDFLARE_TEST_ARTIFACTS !== "0";

const { test } = Test.make({ providers: Cloudflare.providers() });

const NAMESPACE = "alchemy-artifacts-repository-test";
const tags = ["provider:cloudflare", "provider:cloudflare:artifacts", "live"];

class GitFailed extends Data.TaggedError("GitFailed")<{
  readonly command: string;
  readonly message: string;
}> {}

class RepoStillExists extends Data.TaggedError("RepoStillExists")<{ readonly name: string }> {}

const waitUntilGone = (repo: { accountId: string; namespace: string; repoName: string }) =>
  artifacts
    .getNamespaceRepo({
      accountId: repo.accountId,
      namespace: repo.namespace,
      name: repo.repoName,
    })
    .pipe(
      Effect.flatMap(() => Effect.fail(new RepoStillExists({ name: repo.repoName }))),
      Effect.catchTag("RepoNotFound", () => Effect.void),
      Effect.retry({
        while: (e) => e._tag === "RepoStillExists",
        schedule: Schedule.spaced("2 seconds"),
        times: 10,
      }),
    );

const git = Effect.fn(function* (
  cwd: string,
  env: Readonly<Record<string, string>>,
  ...args: string[]
) {
  const process = yield* ChildProcess.make("git", args, {
    cwd,
    env,
    extendEnv: true,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = yield* Effect.all(
    [
      process.stdout.pipe(Stream.decodeText(), Stream.mkString),
      process.stderr.pipe(Stream.decodeText(), Stream.mkString),
      process.exitCode,
    ],
    { concurrency: "unbounded" },
  );
  if (code !== 0) return yield* new GitFailed({ command: args[0]!, message: stderr });
  return stdout.trim();
}, Effect.scoped);

test.provider.skipIf(!ARTIFACTS_ENABLED)(
  "creates, keeps, refuses to change, replaces and deletes a repository",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { accountId } = yield* yield* CloudflareEnvironment;

      const deploy = (props: { description: string; name?: string }) =>
        stack.deploy(
          Cloudflare.Artifacts.Repository("Repo", { namespace: NAMESPACE, ...props }).pipe(
            destroy(),
          ),
        );

      const created = yield* deploy({ description: "first" });
      expect(created.namespace).toBe(NAMESPACE);
      expect(created.accountId).toBe(accountId);
      const live = yield* artifacts.getNamespaceRepo({
        accountId,
        namespace: NAMESPACE,
        name: created.repoName,
      });
      expect(live.id).toBe(created.repoId);
      expect(live.remote).toBe(created.remote);
      expect(live.description).toBe("first");

      // Unchanged props keep the repository.
      expect((yield* deploy({ description: "first" })).repoId).toBe(created.repoId);

      // A create-only setting fails the deploy and leaves the repository alone.
      const refused = yield* deploy({ description: "second" }).pipe(Effect.exit);
      expect(refused._tag).toBe("Failure");
      expect(JSON.stringify(refused)).toContain("RepositorySettingImmutable");
      const kept = yield* artifacts.getNamespaceRepo({
        accountId,
        namespace: NAMESPACE,
        name: created.repoName,
      });
      expect(kept.id).toBe(created.repoId);

      // A new name is a new repository.
      const name = `renamed-${stack.stage}`.toLowerCase();
      const replaced = yield* deploy({ description: "second", name });
      expect(replaced.repoName).toBe(name);
      expect(replaced.repoId).not.toBe(created.repoId);
      yield* waitUntilGone(created);

      yield* stack.destroy();
      yield* waitUntilGone(replaced);

      // A repository brings back a namespace that was deleted.
      yield* artifacts.deleteNamespace({ accountId, namespace: NAMESPACE }).pipe(
        Effect.retry({
          while: (e) => e._tag === "NamespaceNotEmpty",
          schedule: Schedule.spaced("2 seconds"),
          times: 10,
        }),
      );
      const revived = yield* deploy({ description: "third" });
      expect(revived.namespace).toBe(NAMESPACE);
      yield* stack.destroy();
      yield* waitUntilGone(revived);
    }),
  { tags, timeout: 120_000 },
);

test.provider.skipIf(!ARTIFACTS_ENABLED)(
  "git clones and pushes with the remote PushRepository gives a Worker",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { repo, url } = yield* stack.deploy(
        Effect.gen(function* () {
          const repo = yield* PushedRepo;
          const worker = yield* ArtifactsPushWorker;
          return { repo, url: worker.url.as<string>() };
        }),
      );

      // A new workers.dev URL answers 404 at first, and a new API token 403.
      const remote = yield* HttpClient.get(url).pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap((response) => response.json),
        Effect.map((body) => body as unknown as GitRemote),
        Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 30 }),
      );
      expect(remote.url).toBe(repo.remote);

      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-artifacts-push-" });
      const run = (...args: string[]) => git(dir, remote.env, ...args);
      yield* run("clone", remote.url, ".");
      yield* fs.writeFileString(`${dir}/README.md`, "# pushed\n");
      yield* run("add", "README.md");
      yield* run(
        "-c",
        "user.name=alchemy",
        "-c",
        "user.email=test@alchemy.run",
        "commit",
        "-m",
        "pushed",
      );
      yield* run("push", remote.url, "HEAD:refs/heads/main");
      const sha = yield* run("rev-parse", "HEAD");

      const [head] = yield* artifacts.getNamespaceRepoLog({
        accountId: repo.accountId,
        namespace: repo.namespace,
        name: repo.repoName,
        ref: "main",
        limit: 1,
      });
      expect(head?.hash).toBe(sha);
      // The credential is in the command's environment, never on disk.
      expect(yield* fs.readFileString(`${dir}/.git/config`)).not.toContain("art_v");

      yield* stack.destroy();
      yield* waitUntilGone(repo);
    }).pipe(Effect.scoped),
  { tags: [...tags, "provider:cloudflare:worker"], timeout: 180_000 },
);
