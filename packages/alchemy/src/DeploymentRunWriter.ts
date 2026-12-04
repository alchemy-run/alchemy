import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import * as Result from "effect/Result";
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
  "GITHUB_REF",
  "GITHUB_HEAD_REF",
  "GITHUB_EVENT_PATH",
  "GITHUB_RUN_ID",
  "GITHUB_RUN_ATTEMPT",
];

/**
 * Where this run is: the directory the process started in, and the variables
 * of the process itself. They describe the runner, so the stack's
 * configuration is not asked: a dotenv file or a secrets provider cannot
 * override them, and a disabled `ProcessEnv` does not hide them.
 */
export const currentRunEnvironment = (
  stackFile: string | undefined,
): Effect.Effect<RunEnvironment> =>
  Effect.sync(() => ({
    cwd: initialCwd,
    env: Object.fromEntries(VARIABLES.map((name) => [name, process.env[name]])),
    stackFile,
  }));

/** The part of the GitHub Actions event payload that the record reads. A push event has no `pull_request`. */
const EventPayload = Schema.fromJsonString(
  Schema.Struct({
    pull_request: Schema.optionalKey(
      Schema.Struct({ number: Schema.Number, head: Schema.Struct({ sha: Schema.String }) }),
    ),
  }),
);

const GITHUB_SERVER_URL = "https://github.com";

const isNameSegment = (segment: string | undefined): segment is string =>
  segment !== undefined && /^[A-Za-z0-9._-]+$/.test(segment) && segment !== "." && segment !== "..";

/** Host and path of an `https://` or `ssh://` URL, without its credentials and port. */
const urlLocation = (remote: string) => {
  if (!URL.canParse(remote)) return undefined;
  const url = new URL(remote);
  return url.protocol === "https:" || url.protocol === "ssh:"
    ? { host: url.hostname, path: url.pathname }
    : undefined;
};

/** Host and path of an scp-like remote, `user@host:path`. */
const scpLocation = (remote: string) => {
  const match = /^(?:[^@/:]+@)?([^@/:]+):(.*)$/.exec(remote);
  const [host, path] = [match?.[1], match?.[2]];
  return host === undefined || path === undefined ? undefined : { host, path };
};

/**
 * `owner/repo` of a git remote on github.com, or undefined. A remote with a
 * query or a fragment, or with other characters in the owner or the
 * repository than GitHub allows, is refused whole: such a part can hold a
 * token, and nothing of a refused remote is returned.
 */
const githubRepositoryOf = (remote: string): string | undefined => {
  if (/[?#\s]/.test(remote)) return undefined;
  const location = remote.includes("://") ? urlLocation(remote) : scpLocation(remote);
  if (location?.host.toLowerCase() !== "github.com") return undefined;
  const segments = location.path.replace(/^\/|\/$/g, "").split("/");
  const [owner, repository] = [segments[0], segments[1]?.replace(/\.git$/, "")];
  return segments.length === 2 && isNameSegment(owner) && isNameSegment(repository)
    ? `${owner}/${repository}`
    : undefined;
};

/** What the record of a run leaves out, each with why, for the one debug line of the run. */
type Gaps = Array<string>;

/** Notes that `what` is not known because of `why`, and gives undefined for it. */
const gap = (gaps: Gaps, what: string, why: string) => {
  gaps.push(`${what} (${why})`);
  return undefined;
};

/** A value the run looked for, or why it has none. */
type Found<A> = Result.Result<A, string>;

/** The value of `found`, or undefined with a gap. */
const orGap = <A>(gaps: Gaps, what: string, found: Found<A>) =>
  Result.isSuccess(found) ? found.success : gap(gaps, what, found.failure);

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
      // A git that hangs, such as on a stale network mount, must not hold the deploy.
      Effect.timeoutOrElse({
        duration: "5 seconds",
        orElse: () => Effect.fail(`${command} did not finish in 5 seconds`),
      }),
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
    if (
      relative === "" ||
      relative === ".." ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      return yield* Effect.fail(`${stackFile} is outside the repository`);
    }
    return relative.split(path.sep).join("/");
  });

/** What git says about the working directory. Each value fails alone. */
interface Checkout {
  /** Undefined for a stack that was not imported from a file, which is no gap. */
  readonly stackFile: Found<string> | undefined;
  readonly commit: Found<string>;
  /** A detached HEAD has no ref, and `symbolic-ref` fails on it. */
  readonly ref: Found<string>;
  readonly origin: Found<string>;
}

const readCheckout = ({ cwd, stackFile }: RunEnvironment): Effect.Effect<Checkout> =>
  Effect.all(
    {
      stackFile:
        stackFile === undefined
          ? Effect.succeed(undefined)
          : Effect.result(stackFileOf(cwd, stackFile)),
      commit: Effect.result(git(cwd, ["rev-parse", "HEAD"])),
      ref: Effect.result(git(cwd, ["symbolic-ref", "-q", "HEAD"])),
      origin: Effect.result(git(cwd, ["remote", "get-url", "origin"])),
    },
    { concurrency: "unbounded" },
  );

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

/**
 * Whether a workflow checked out another github.com repository than its own
 * into the working directory. The runner's variables describe the workflow's
 * repository, so they say nothing of such a checkout.
 */
const isCheckoutOfAnotherRepository = (env: RunEnvironment["env"], checkout: Checkout) => {
  const workflow = variable(env, "GITHUB_REPOSITORY");
  const checkedOut = Result.isSuccess(checkout.origin)
    ? githubRepositoryOf(checkout.origin.success)
    : undefined;
  return (
    workflow !== undefined &&
    checkedOut !== undefined &&
    checkedOut.toLowerCase() !== workflow.toLowerCase()
  );
};

const stackFileIn = (checkout: Checkout, gaps: Gaps) =>
  checkout.stackFile === undefined ? undefined : orGap(gaps, "the stack file", checkout.stackFile);

const fromGitHubActions = ({ env }: RunEnvironment, checkout: Checkout, gaps: Gaps) =>
  Effect.gen(function* () {
    const stackFile = stackFileIn(checkout, gaps);
    const repository = repositoryOfActions(gaps, env);
    // A workflow can check out another commit than the one of its event, so GITHUB_SHA is not read.
    const commit = orGap(gaps, "the commit", checkout.commit);
    const ref = variable(env, "GITHUB_REF") ?? gap(gaps, "the ref", "GITHUB_REF is not set");
    const eventPath = variable(env, "GITHUB_EVENT_PATH");
    const payload =
      eventPath === undefined
        ? undefined
        : orGap(
            gaps,
            "the pull request and its head commit",
            yield* Effect.result(readEventPayload(eventPath)),
          );
    const pullRequest = payload?.pull_request;
    const mergeRef = /^refs\/pull\/(\d+)\/merge$/.exec(ref ?? "");
    const number = pullRequest?.number ?? mergeRef?.[1];
    const headRef = variable(env, "GITHUB_HEAD_REF");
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
              ...(headRef === undefined ? {} : { headRef: `refs/heads/${headRef}` }),
              ...(pullRequest === undefined ? {} : { headCommit: pullRequest.head.sha }),
            },
          }),
    };
  });

const repositoryOfCheckout = (
  checkout: Checkout,
  gaps: Gaps,
): DeploymentRunRepository | undefined => {
  const origin = orGap(gaps, "the repository", checkout.origin);
  if (origin === undefined) return undefined;
  const name = githubRepositoryOf(origin);
  // Nothing of the remote is logged: it can hold a token.
  if (name === undefined) {
    return gap(gaps, "the repository", "the origin remote is not a repository on github.com");
  }
  return { provider: "github", serverUrl: GITHUB_SERVER_URL, name };
};

const fromCheckout = (checkout: Checkout, gaps: Gaps) => {
  const stackFile = stackFileIn(checkout, gaps);
  const repository = repositoryOfCheckout(checkout, gaps);
  const commit = orGap(gaps, "the commit", checkout.commit);
  // Outside git the commit already says why.
  const ref = orGap(
    gaps,
    "the ref",
    Result.mapError(checkout.ref, (why) => (commit === undefined ? why : "HEAD is detached")),
  );
  return {
    ...(stackFile === undefined ? {} : { stackFile }),
    ...(repository === undefined ? {} : { repository }),
    ...(commit === undefined ? {} : { commit }),
    ...(ref === undefined ? {} : { ref }),
  };
};

/**
 * The record of this run: from the GitHub Actions variables and the event
 * payload when GITHUB_ACTIONS is `true`, else from git in `cwd`. A workflow
 * that checked out another github.com repository than its own is read from
 * git too. The commit always comes from git. No request leaves the machine,
 * so a checkout gives a repository without ids. A value that cannot be found
 * is left out, and one debug line names each such value and why; nothing is
 * guessed, and nothing here fails a deploy. With nothing found the record
 * still holds `recordedAt` and `ci`.
 */
export const deriveDeploymentRun = (where: RunEnvironment): Effect.Effect<DeploymentRun> =>
  Effect.gen(function* () {
    const gaps: Gaps = [];
    const checkout = yield* readCheckout(where);
    const found =
      where.env["GITHUB_ACTIONS"] === "true" && !isCheckoutOfAnotherRepository(where.env, checkout)
        ? yield* fromGitHubActions(where, checkout, gaps)
        : fromCheckout(checkout, gaps);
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
