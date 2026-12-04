import { expect, layer } from "@alchemy.run/test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { MinimumLogLevel } from "effect/References";
import * as TestClock from "effect/testing/TestClock";
import {
  currentRunEnvironment,
  deriveDeploymentRun,
  type RunEnvironment,
} from "@/DeploymentRunWriter.ts";

const git = (cwd: string, ...args: string[]) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const out = yield* spawner.string(
      ChildProcess.make("git", args, {
        cwd,
        // Keep the user's global git config, such as commit signing, out of the result.
        env: { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
        extendEnv: true,
      }),
    );
    return out.trim();
  });

/** A repository in a temporary directory, on `branch`, with `origin` as its remote. */
const checkout = (branch: string, origin: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-deployment-run-" });
    yield* git(root, "init", "-q", "-b", branch);
    yield* git(root, "remote", "add", "origin", origin);
    return root;
  });

const commit = (root: string) =>
  Effect.gen(function* () {
    yield* git(
      root,
      "-c",
      "user.name=deploy",
      "-c",
      "user.email=",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "first",
    );
    return yield* git(root, "rev-parse", "HEAD");
  });

/** The record of a run in `where`, and what the writer logged for it at the debug level. */
const derive = (where: RunEnvironment) => {
  const notes: string[] = [];
  const capture = Logger.make(({ logLevel, message }) => {
    if (logLevel === "Debug") notes.push(String(message));
  });
  return deriveDeploymentRun(where).pipe(
    Effect.provide(Logger.layer([capture])),
    Effect.provideService(MinimumLogLevel, "Debug"),
    Effect.map((run) => ({ run, notes })),
  );
};

const recordedAt = "2030-01-02T03:04:05.000Z";

layer(NodeServices.layer)("the deployment run a deploy records", (it) => {
  it.effect(
    "a pull request on GitHub Actions: the checked-out commit, the merge ref, the change and its head",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* TestClock.setTime(Date.parse(recordedAt));
        const root = yield* checkout("main", "https://github.com/acme/web.git");
        const checkedOut = yield* commit(root);
        const app = path.join(root, "apps", "web");
        yield* fs.makeDirectory(app, { recursive: true });
        yield* fs.writeFileString(path.join(app, "alchemy.run.ts"), "");
        const headCommit = "2222222222222222222222222222222222222222";
        const eventPath = path.join(root, "event.json");
        yield* fs.writeFileString(
          eventPath,
          JSON.stringify({
            action: "synchronize",
            pull_request: { number: 42, head: { ref: "feature", sha: headCommit } },
          }),
        );

        const { run, notes } = yield* derive({
          cwd: app,
          stackFile: "alchemy.run.ts",
          env: {
            CI: "true",
            GITHUB_ACTIONS: "true",
            GITHUB_SERVER_URL: "https://github.com",
            GITHUB_REPOSITORY: "acme/web",
            GITHUB_REPOSITORY_ID: "1001",
            GITHUB_REPOSITORY_OWNER_ID: "2002",
            // The merge commit of the event, which this workflow did not check out.
            GITHUB_SHA: "3333333333333333333333333333333333333333",
            GITHUB_REF: "refs/pull/42/merge",
            GITHUB_HEAD_REF: "feature",
            GITHUB_EVENT_PATH: eventPath,
            GITHUB_RUN_ID: "7001",
            GITHUB_RUN_ATTEMPT: "2",
          },
        });

        expect(run).toEqual({
          version: 1,
          recordedAt,
          stackFile: "apps/web/alchemy.run.ts",
          repository: {
            provider: "github",
            serverUrl: "https://github.com",
            id: "1001",
            ownerId: "2002",
            name: "acme/web",
          },
          commit: checkedOut,
          ref: "refs/pull/42/merge",
          change: {
            id: "42",
            url: "https://github.com/acme/web/pull/42",
            headRef: "refs/heads/feature",
            headCommit,
          },
          ci: {
            system: "github-actions",
            url: "https://github.com/acme/web/actions/runs/7001/attempts/2",
          },
        });
        expect(notes).toEqual([]);
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "a workflow that checked out another repository records that checkout, and no change",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(recordedAt));
        const root = yield* checkout("main", "git@github.com:acme/infra.git");
        const checkedOut = yield* commit(root);

        const { run, notes } = yield* derive({
          cwd: root,
          env: {
            GITHUB_ACTIONS: "true",
            GITHUB_SERVER_URL: "https://github.com",
            GITHUB_REPOSITORY: "acme/web",
            GITHUB_REPOSITORY_ID: "1001",
            GITHUB_REPOSITORY_OWNER_ID: "2002",
            GITHUB_REF: "refs/pull/42/merge",
            GITHUB_HEAD_REF: "feature",
            GITHUB_RUN_ID: "7001",
            GITHUB_RUN_ATTEMPT: "1",
          },
        });

        expect(run).toEqual({
          version: 1,
          recordedAt,
          repository: { provider: "github", serverUrl: "https://github.com", name: "acme/infra" },
          commit: checkedOut,
          ref: "refs/heads/main",
          ci: {
            system: "github-actions",
            url: "https://github.com/acme/web/actions/runs/7001/attempts/1",
          },
        });
        expect(notes).toEqual([]);
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "a deploy by hand: the repository of the origin remote without ids or credentials, and no CI",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(recordedAt));
        const root = yield* checkout("main", "https://deploy:FAKE@GitHub.com/acme/web.git");
        const checkedOut = yield* commit(root);

        const { run, notes } = yield* derive({ cwd: root, env: {} });

        expect(run).toEqual({
          version: 1,
          recordedAt,
          repository: { provider: "github", serverUrl: "https://github.com", name: "acme/web" },
          commit: checkedOut,
          ref: "refs/heads/main",
          ci: null,
        });
        expect(notes).toEqual([]);
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "what a run cannot find is left out, with one debug line that names it and nothing of the remote",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(recordedAt));
        // No commit yet, a stack file that is not there, and a remote with a query.
        const root = yield* checkout("main", "https://github.com/acme/web.git?token=FAKE");

        const { run, notes } = yield* derive({
          cwd: root,
          stackFile: "alchemy.run.ts",
          env: { CI: "1" },
        });

        expect(run).toEqual({
          version: 1,
          recordedAt,
          ref: "refs/heads/main",
          ci: { system: "unknown" },
        });
        expect(notes).toHaveLength(1);
        expect(notes[0]).toContain("the stack file (alchemy.run.ts is gone)");
        expect(notes[0]).toContain(
          "the repository (the origin remote is not a repository on github.com)",
        );
        expect(notes[0]).toContain("the commit (git rev-parse HEAD failed");
        expect(notes[0]).not.toContain("FAKE");
      }),
    { tags: ["unit", "local"] },
  );

  it.effect(
    "the variables of a run come from the process, whatever the stack's configuration says",
    () =>
      Effect.gen(function* () {
        const env = { CI: "from a provider", GITHUB_RUN_ID: "from a provider" };
        const where = yield* currentRunEnvironment("alchemy.run.ts").pipe(
          Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
        );

        expect(where.stackFile).toBe("alchemy.run.ts");
        expect(where.env["CI"]).toBe(process.env.CI);
        expect(where.env["GITHUB_RUN_ID"]).toBe(process.env.GITHUB_RUN_ID);
      }),
    { tags: ["unit", "local"] },
  );
});
