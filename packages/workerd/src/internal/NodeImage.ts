/**
 * A pool's node image as a tarball, for a host that loads it onto a
 * machine itself instead of pulling it from a registry.
 *
 * @internal
 */
import * as Output from "alchemy/Output";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";

/** Docker failed to build or save a pool's node image. */
export class NodeImageBuildFailed extends Data.TaggedError("Workerd.NodeImageBuildFailed")<{
  readonly message: string;
}> {}

const docker = Effect.fn("Workerd.docker")(function* (args: Array<string>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(
    ChildProcess.make("docker", args, {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      extendEnv: true,
    }),
  );
  const [exitCode, stdout, stderr] = yield* Effect.all(
    [
      child.exitCode,
      child.stdout.pipe(Stream.decodeText, Stream.mkString),
      child.stderr.pipe(Stream.decodeText, Stream.mkString),
    ],
    { concurrency: "unbounded" },
  );
  if (exitCode !== 0) {
    return yield* new NodeImageBuildFailed({
      message: `docker ${args[0]} exited with ${exitCode}: ${(stderr || stdout).trim().slice(-800)}`,
    });
  }
  return stdout.trim();
}, Effect.scoped);

/**
 * Build the node image from a pool's program for `platform`, save it
 * beside the program, and resolve to the tarball's path. The image is
 * tagged `workerd-node:<hash>`, the name `docker load` reports on the machine.
 */
export const saveNodeImage = (
  program: Output.Output<{ readonly dir: string; readonly hash: string }>,
  platform: "linux/amd64" | "linux/arm64",
) =>
  program.pipe(
    Output.mapEffect(({ dir, hash }) =>
      Effect.gen(function* () {
        const tag = `workerd-node:${hash}`;
        const tarball = `${dir.replace(/\/+$/, "")}.tar`;
        yield* docker(["build", "--platform", platform, "-t", tag, dir]);
        yield* docker(["save", tag, "-o", tarball]);
        return tarball;
      }).pipe(Effect.orDie),
    ),
  );

/** A shell line that loads a saved image and sets `IMAGE` to its name. */
export const loadNodeImage = (path: string) =>
  `IMAGE="$(docker load -i ${path} | sed -n 's/^Loaded image: //p' | tail -1)"`;
