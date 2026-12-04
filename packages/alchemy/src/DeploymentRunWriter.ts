import * as Config from "effect/Config";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import type {
  DeploymentRun,
  DeploymentRunCi,
  DeploymentRunRepository,
} from "./State/DeploymentRun.ts";
import { exec } from "./Util/exec.ts";
import { initialCwd } from "./Util/Node.ts";

/** Where a deploy runs. */
export interface RunEnvironment {
  /** The working directory of the run. */
  readonly cwd: string;
  /** The environment variables of the run. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The stack file, absolute or relative to `cwd`. Undefined for a stack that was not imported from a file. */
  readonly stackFile?: string;
}

/** The variables the record reads. */
const VARIABLES: ReadonlyArray<string> = [
  "CI",
  "GITHUB_ACTIONS",
  "GITHUB_SERVER_URL",
  "GITHUB_REPOSITORY",
  "GITHUB_REPOSITORY_ID",
  "GITHUB_REPOSITORY_OWNER_ID",
  "GITHUB_SHA",
  "GITHUB_REF",
  "GITHUB_HEAD_REF",
  "GITHUB_EVENT_PATH",
  "GITHUB_RUN_ID",
  "GITHUB_RUN_ATTEMPT",
];

/**
 * Where this run is: the directory the process started in, and the variables
 * of the run's configuration. A variable whose source fails reads as not set.
 */
export const currentRunEnvironment = (
  stackFile: string | undefined,
): Effect.Effect<RunEnvironment> =>
  Effect.forEach(VARIABLES, (name) =>
    Config.String(name).pipe(
      Config.option,
      Effect.orElseSucceed(() => Option.none<string>()),
      Effect.map((value): [string, string | undefined] => [name, Option.getOrUndefined(value)]),
    ),
  ).pipe(
    Effect.map((entries) => ({ cwd: initialCwd, env: Object.fromEntries(entries), stackFile })),
  );

/** The part of the GitHub Actions event payload that the record reads. A push event has no `pull_request`. */
const EventPayload = Schema.fromJsonString(
  Schema.Struct({
    pull_request: Schema.optionalKey(
      Schema.Struct({ number: Schema.Number, head: Schema.Struct({ sha: Schema.String }) }),
    ),
  }),
);

/** `owner/name` of an https, ssh, or scp-like git URL of github.com. */
const GITHUB_REMOTE_URL =
  /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([^/]+)\/([^/]+?)(?:\.git)?\/?$/;

const GITHUB_SERVER_URL = "https://github.com";

/** What the record of a run leaves out, each with why, for the one debug line of the run. */
type Gaps = Array<string>;

/** Notes that `what` is not known because of `why`, and gives undefined for it. */
const gap = (gaps: Gaps, what: string, why: string) => {
  gaps.push(`${what} (${why})`);
  return undefined;
};

/** The value of `effect`, or undefined with a gap when it fails. */
const orGap = <A>(gaps: Gaps, what: string, effect: Effect.Effect<A, string>) =>
  effect.pipe(Effect.catch((why) => Effect.sync(() => gap(gaps, what, why))));

/**
 * A platform service of the run. The engine's own requirements do not name
 * these, so a run without one leaves out the values that need it.
 */
const platform = <I, S>(key: Context.Key<I, S>, name: string) =>
  Effect.serviceOption(key).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.fail(`this run has no ${name}`),
        onSome: (service) => Effect.succeed(service),
      }),
    ),
  );

const git = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const spawner = yield* platform(ChildProcessSpawner, "process spawner");
    const command = `git ${args.join(" ")}`;
    const { exitCode, stdout, stderr } = yield* exec(
      ChildProcess.make("git", ["-C", cwd, ...args]),
    ).pipe(
      Effect.scoped,
      Effect.provideService(ChildProcessSpawner, spawner),
      Effect.mapError((error) => `${command} did not run: ${error.message}`),
    );
    if (exitCode !== 0) {
      // Only the first line of stderr, never stdout: stdout can hold a remote URL.
      const reason = stderr.trim().split("\n")[0];
      return yield* Effect.fail(`${command} failed${reason ? `: ${reason}` : ""}`);
    }
    return stdout.trim();
  });

/** The stack file from the repository root, POSIX separators. */
const stackFileOf = (cwd: string, stackFile: string) =>
  Effect.gen(function* () {
    const fs = yield* platform(FileSystem.FileSystem, "file system");
    const path = yield* platform(Path.Path, "path service");
    const top = yield* git(cwd, ["rev-parse", "--show-toplevel"]);
    // git prints the real path, and the working directory can hold a symlink, such as macOS /tmp.
    const [realTop, realFile] = yield* Effect.all([
      fs.realPath(top),
      fs.realPath(path.resolve(cwd, stackFile)),
    ]).pipe(Effect.mapError(() => `${stackFile} is gone`));
    const relative = path.relative(realTop, realFile);
    if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
      return yield* Effect.fail(`${stackFile} is outside the repository`);
    }
    return relative.split(path.sep).join("/");
  });

const variable = (env: RunEnvironment["env"], name: string) => {
  const value = env[name];
  return value === undefined || value === "" ? undefined : value;
};

const idVariable = (gaps: Gaps, env: RunEnvironment["env"], name: string, what: string) => {
  const value = variable(env, name);
  if (value === undefined) return gap(gaps, what, `${name} is not set`);
  return /^\d+$/.test(value) ? value : gap(gaps, what, `${name} is not digits: ${value}`);
};

const ciOf = (gaps: Gaps, env: RunEnvironment["env"]): DeploymentRunCi | null => {
  if (env["GITHUB_ACTIONS"] === "true") {
    const names = ["GITHUB_SERVER_URL", "GITHUB_REPOSITORY", "GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT"];
    const unset = names.filter((name) => variable(env, name) === undefined);
    if (unset.length > 0) {
      gap(gaps, "the CI run URL", `${unset.join(", ")} not set`);
      return { system: "github-actions" };
    }
    return {
      system: "github-actions",
      url: `${env["GITHUB_SERVER_URL"]}/${env["GITHUB_REPOSITORY"]}/actions/runs/${env["GITHUB_RUN_ID"]}/attempts/${env["GITHUB_RUN_ATTEMPT"]}`,
    };
  }
  const ci = env["CI"];
  return ci === undefined || ["", "false", "0"].includes(ci) ? null : { system: "unknown" };
};

const readEventPayload = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* platform(FileSystem.FileSystem, "file system");
    const text = yield* fs
      .readFileString(file)
      .pipe(Effect.mapError(() => `GITHUB_EVENT_PATH ${file} cannot be read`));
    return yield* Schema.decodeEffect(EventPayload)(text).pipe(
      Effect.mapError(() => `GITHUB_EVENT_PATH ${file} is not an event payload`),
    );
  });

const repositoryOfActions = (
  gaps: Gaps,
  env: RunEnvironment["env"],
): DeploymentRunRepository | undefined => {
  const serverUrl = variable(env, "GITHUB_SERVER_URL");
  const name = variable(env, "GITHUB_REPOSITORY");
  if (serverUrl === undefined || name === undefined) {
    return gap(gaps, "the repository", "GITHUB_SERVER_URL or GITHUB_REPOSITORY is not set");
  }
  const id = idVariable(gaps, env, "GITHUB_REPOSITORY_ID", "the repository id");
  const ownerId = idVariable(gaps, env, "GITHUB_REPOSITORY_OWNER_ID", "the owner id");
  return {
    provider: "github",
    serverUrl,
    ...(id === undefined ? {} : { id }),
    ...(ownerId === undefined ? {} : { ownerId }),
    name,
  };
};

/** A stack that was not imported from a file has no stack file, which is no gap. */
const stackFileIn = ({ cwd, stackFile }: RunEnvironment, gaps: Gaps) =>
  stackFile === undefined
    ? Effect.succeed(undefined)
    : orGap(gaps, "the stack file", stackFileOf(cwd, stackFile));

const fromGitHubActions = (where: RunEnvironment, gaps: Gaps) =>
  Effect.gen(function* () {
    const { cwd, env } = where;
    const stackFile = yield* stackFileIn(where, gaps);
    const repository = repositoryOfActions(gaps, env);
    const sha = variable(env, "GITHUB_SHA");
    // A workflow can check out another commit than the one of its event.
    const commit = yield* git(cwd, ["rev-parse", "HEAD"]).pipe(
      Effect.catch((why) =>
        Effect.sync(() => sha ?? gap(gaps, "the commit", `${why}, and GITHUB_SHA is not set`)),
      ),
    );
    const headRef = variable(env, "GITHUB_HEAD_REF");
    const ref =
      headRef === undefined
        ? (variable(env, "GITHUB_REF") ?? gap(gaps, "the ref", "GITHUB_REF is not set"))
        : `refs/heads/${headRef}`;
    const eventPath = variable(env, "GITHUB_EVENT_PATH");
    const payload =
      eventPath === undefined
        ? undefined
        : yield* orGap(gaps, "the pull request and its head commit", readEventPayload(eventPath));
    const pullRequest = payload?.pull_request;
    const mergeRef = /^refs\/pull\/(\d+)\/merge$/.exec(env["GITHUB_REF"] ?? "");
    const number = pullRequest?.number ?? mergeRef?.[1];
    return {
      ...(stackFile === undefined ? {} : { stackFile }),
      ...(repository === undefined ? {} : { repository }),
      ...(commit === undefined ? {} : { commit }),
      ...(ref === undefined ? {} : { ref }),
      ...(number === undefined
        ? {}
        : {
            change: {
              id: String(number),
              ...(repository === undefined
                ? {}
                : { url: `${repository.serverUrl}/${repository.name}/pull/${number}` }),
              ...(pullRequest === undefined ? {} : { headCommit: pullRequest.head.sha }),
            },
          }),
    };
  });

const repositoryOfCheckout = (cwd: string, gaps: Gaps) =>
  Effect.gen(function* () {
    const origin = yield* orGap(gaps, "the repository", git(cwd, ["remote", "get-url", "origin"]));
    if (origin === undefined) return undefined;
    const match = GITHUB_REMOTE_URL.exec(origin);
    // The URL itself is not logged: it can hold a token.
    if (match === null) {
      return gap(gaps, "the repository", "the origin remote is not on github.com");
    }
    const repository: DeploymentRunRepository = {
      provider: "github",
      serverUrl: GITHUB_SERVER_URL,
      name: `${match[1]}/${match[2]}`,
    };
    return repository;
  });

const fromCheckout = (where: RunEnvironment, gaps: Gaps) =>
  Effect.gen(function* () {
    const { cwd } = where;
    const stackFile = yield* stackFileIn(where, gaps);
    const repository = yield* repositoryOfCheckout(cwd, gaps);
    const commit = yield* orGap(gaps, "the commit", git(cwd, ["rev-parse", "HEAD"]));
    // symbolic-ref fails on a detached HEAD, which has no ref; outside git the commit says why.
    const ref = yield* orGap(
      gaps,
      "the ref",
      git(cwd, ["symbolic-ref", "-q", "HEAD"]).pipe(
        Effect.mapError((why) => (commit === undefined ? why : "HEAD is detached")),
      ),
    );
    return {
      ...(stackFile === undefined ? {} : { stackFile }),
      ...(repository === undefined ? {} : { repository }),
      ...(commit === undefined ? {} : { commit }),
      ...(ref === undefined ? {} : { ref }),
    };
  });

/**
 * The record of this run: from the GitHub Actions variables and the event
 * payload when GITHUB_ACTIONS is `true`, else from git in `cwd`. No request
 * leaves the machine, so a checkout gives a repository without ids. A value
 * that cannot be found is left out, and one debug line names each such value
 * and why; nothing is guessed, and nothing here fails a deploy. With nothing
 * found the record still holds `recordedAt` and `ci`.
 */
export const deriveDeploymentRun = (where: RunEnvironment): Effect.Effect<DeploymentRun> =>
  Effect.gen(function* () {
    const gaps: Gaps = [];
    const found =
      where.env["GITHUB_ACTIONS"] === "true"
        ? yield* fromGitHubActions(where, gaps)
        : yield* fromCheckout(where, gaps);
    const ci = ciOf(gaps, where.env);
    if (gaps.length > 0) {
      // Debug level: a deploy outside git, or from another host than github.com, is no fault.
      yield* Effect.logDebug(
        `The deployment run record leaves out what this run cannot find: ${gaps.join("; ")}.`,
      );
    }
    const record: DeploymentRun = {
      version: 1,
      recordedAt: DateTime.formatIso(yield* DateTime.now),
      ...found,
      ci,
    };
    return record;
  });
