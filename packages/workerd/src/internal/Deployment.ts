import { createRequire } from "node:module";
/**
 * A Worker published to a cluster's bucket as a named deployment, with
 * `workerd deploy`. Every node of the cluster serves the published version
 * from its next start, so the pool restarts its nodes when the version
 * changes: no node image is built.
 *
 * `workerd deploy` runs where the deploy runs, with the bucket's keys in its
 * environment. workerd has no command that removes a deployment: a Worker
 * that is no longer published stays in the bucket's catalog, and a node
 * skips it once its own configuration defines a service of that name.
 *
 * @internal
 */
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import type { Providers } from "../Providers.ts";

export interface WorkerDeploymentProps {
  /** The deployment's name: the Worker's name on its pool. */
  name: string;
  /** The directory holding `deployment.capnp` and the modules it embeds. */
  dir: string;
  /** A hash of that directory's contents: a change publishes a new version. */
  hash: string;
  /** The cluster's bucket, with the pool's prefix: what its nodes read. */
  bucket: string;
  /** What reaches the bucket from here: its endpoint, region and keys. */
  environment: Record<string, string | Redacted.Redacted<string>>;
}

export interface WorkerDeployment extends Resource<
  "Workerd.WorkerDeployment",
  WorkerDeploymentProps,
  {
    /** The deployment's name. */
    name: string;
    /** The version workerd published, a hash of the deployment. */
    version: string;
    /** The hash of the directory it was published from. */
    hash: string;
    /** The bucket it was published to. */
    bucket: string;
  },
  never,
  Providers
> {}

export const WorkerDeployment = Resource<WorkerDeployment>("Workerd.WorkerDeployment");

/** `workerd deploy` could not be run, or refused the deployment. */
export class DeploymentFailed extends Data.TaggedError("Workerd.DeploymentFailed")<{
  readonly message: string;
  /** The bucket refused the keys: true of a key created moments ago. */
  readonly notYetAuthorized?: boolean;
}> {}

/** The `workerd` binary of the package installed where the deploy runs. */
const workerdBinary = Effect.try({
  try: () => {
    const require = createRequire(`${process.cwd()}/`);
    const resolve = (from: NodeJS.Require) => from.resolve("workerd/bin/workerd");
    try {
      return resolve(require);
    } catch {
      return resolve(createRequire(import.meta.url));
    }
  },
  catch: () =>
    new DeploymentFailed({
      message:
        "A Worker published as a named deployment needs the `workerd` package where the " +
        "deploy runs: it publishes with `workerd deploy`. Install it: `npm install -D workerd`.",
    }),
});

export const WorkerDeploymentProvider = () =>
  Provider.succeed(WorkerDeployment, {
    stables: ["name"],
    diff: Effect.fn(function* ({ news, output }) {
      if (output === undefined || !isResolved(news)) return undefined;
      if (news.name !== output.name || news.bucket !== output.bucket) {
        return { action: "replace" as const };
      }
      return news.hash === output.hash ? undefined : ({ action: "update" } as const);
    }),
    reconcile: Effect.fn(function* ({ news, output }) {
      // Published already, from these same files: workerd would answer the
      // same version, so there is nothing to send.
      if (output !== undefined && output.hash === news.hash && output.bucket === news.bucket) {
        return output;
      }
      const binary = yield* workerdBinary;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const publish = Effect.gen(function* () {
        const child = yield* spawner.spawn(
          ChildProcess.make(
            // The package installs the platform's own binary there.
            binary,
            [
              "deploy",
              "--experimental",
              "deployment.capnp",
              "deployment",
              "--name",
              news.name,
              "--bucket",
              news.bucket,
            ],
            {
              cwd: news.dir,
              stdin: "ignore",
              stdout: "pipe",
              stderr: "pipe",
              extendEnv: true,
              env: Object.fromEntries(
                Object.entries(news.environment).map(([name, value]) => [
                  name,
                  Redacted.isRedacted(value) ? Redacted.value(value) : value,
                ]),
              ),
            },
          ),
        );
        const [exitCode, stdout, stderr] = yield* Effect.all(
          [
            child.exitCode,
            child.stdout.pipe(Stream.decodeText, Stream.mkString),
            child.stderr.pipe(Stream.decodeText, Stream.mkString),
          ],
          { concurrency: "unbounded" },
        );
        // "catalog revision 3 selects deployment "api" version <hash>"
        const version = /version ([0-9a-f]{16,})/.exec(stdout)?.[1];
        if (exitCode !== 0 || version === undefined) {
          const output = (stderr || stdout).trim();
          return yield* new DeploymentFailed({
            message: `workerd deploy of '${news.name}' exited with ${exitCode}: ${output.slice(-800)}`,
            // A key created moments ago is refused until the store knows it.
            notYetAuthorized: /\b40[13] (Unauthorized|Forbidden)\b/.test(output),
          });
        }
        return { name: news.name, version, hash: news.hash, bucket: news.bucket };
      }).pipe(Effect.scoped);
      return yield* publish.pipe(
        Effect.retry({
          while: (error) =>
            error._tag === "Workerd.DeploymentFailed" && error.notYetAuthorized === true,
          schedule: Schedule.spaced("3 seconds"),
          times: 10,
        }),
      );
    }),
    delete: () => Effect.void,
  });
