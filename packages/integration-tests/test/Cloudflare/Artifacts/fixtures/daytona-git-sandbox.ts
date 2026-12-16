import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Daytona from "@alchemy.run/daytona";
import * as Gateway from "alchemy/Gateway";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

export const ARTIFACTS_DAYTONA_REPO = "daytona-git-roundtrip";

export const ArtifactsGitNamespace = Cloudflare.Artifacts.Namespace("ArtifactsGitSandbox");

export const DaytonaGitBase = Daytona.Image("ArtifactsGitBase", {
  dockerfile: {
    content: [
      "FROM node:22-bookworm-slim",
      "RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*",
    ].join("\n"),
  },
});

/**
 * Daytona sandbox exercising `Cloudflare.Artifacts.PushRepo` to clone, branch,
 * commit, and push inside an Artifacts Git repository.
 */
export default class DaytonaGitSandbox extends Daytona.Sandbox<DaytonaGitSandbox>()(
  "DaytonaGitSandbox",
  {
    image: DaytonaGitBase,
    main: import.meta.url,
    public: true,
  },
  Effect.gen(function* () {
    const repo = yield* Cloudflare.Artifacts.PushRepo(
      ArtifactsGitNamespace,
      ARTIFACTS_DAYTONA_REPO,
      { ttl: 900 },
    );
    const spawner = yield* ChildProcessSpawner;
    const fs = yield* FileSystem.FileSystem;

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const reqUrl = new URL(request.url, "http://daytona");

        if (reqUrl.pathname === "/git-version") {
          const version = yield* spawner.string(ChildProcess.make("git", ["--version"]));
          return HttpServerResponse.text(version.trim());
        }

        if (reqUrl.pathname === "/roundtrip") {
          const branch = reqUrl.searchParams.get("branch") ?? "agent-feature";
          const { url, env } = yield* repo.remote;
          const workDir = yield* fs.makeTempDirectoryScoped({ prefix: "artifacts-git-" });

          const runGit = (args: ReadonlyArray<string>, cwd?: string) =>
            spawner.string(
              ChildProcess.make("git", [...args], {
                cwd,
                env,
                extendEnv: true,
              }),
            );

          yield* runGit(["clone", url, workDir]);
          yield* runGit(["checkout", "-B", branch], workDir);
          yield* runGit(["config", "user.name", "Alchemy Test"], workDir);
          yield* runGit(["config", "user.email", "test@alchemy.run"], workDir);
          yield* fs.writeFileString(`${workDir}/agent-edit.txt`, `pushed from ${branch}\n`);
          yield* runGit(["add", "agent-edit.txt"], workDir);
          yield* runGit(["commit", "-m", `test commit on ${branch}`], workDir);
          yield* runGit(["push", "-u", "origin", branch], workDir);
          const remoteRefs = yield* runGit(["ls-remote", url, `refs/heads/${branch}`]);

          return yield* HttpServerResponse.json({
            remoteUrl: url,
            branch,
            remoteRefs: remoteRefs.trim(),
          });
        }

        return HttpServerResponse.text("ok");
      }).pipe(Effect.scoped, Effect.orDie),
    };
  }).pipe(Effect.provide(Layer.mergeAll(Cloudflare.Artifacts.PushRepoHttp, Gateway.Unprotected))),
) {}
