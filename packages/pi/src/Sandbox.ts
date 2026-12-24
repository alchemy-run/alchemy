import { Sandboxes, type SandboxHandle } from "@alchemy.run/ai/Sandbox";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { type Connection, RemoteExecutionEnv } from "@earendil-works/pi-env";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { messageOf } from "alchemy/Util/error";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { EnvError, type EnvTarget } from "./Env.ts";
import { openDaemon } from "./internal/daemon.ts";
import { StreamConnection } from "./internal/pienv.ts";

/** pi-env, the daemon that serves Pi's file and shell operations inside the sandbox. */
const PI_ENV_VERSION = "1.11.0";
const PI_ENV = {
  tarball: `https://registry.npmjs.org/@earendil-works/pi-env/-/pi-env-${PI_ENV_VERSION}.tgz`,
  sha512:
    "b62d00dd3045d4886e6b2efa2f3d515eef6bd02c7f0fe857525337f55420ec9abf4d76e3428ee67ff3eb54872c2ada9318105c1a1320d08daadcbfab529a1f47",
  dir: `/tmp/alchemy-pi-env-${PI_ENV_VERSION}`,
};
const DAEMON = `${PI_ENV.dir}/pi-env`;

/** Install the daemon once per sandbox: the npm tarball, checked against its integrity hash. */
const INSTALL = `set -e
if [ ! -x ${DAEMON} ]; then
  mkdir -p ${PI_ENV.dir}
  case "$(uname -m)" in x86_64|amd64) arch=x64 ;; aarch64|arm64) arch=arm64 ;; *) echo "pi-env: unsupported $(uname -m)" >&2; exit 1 ;; esac
  curl -fsSL ${PI_ENV.tarball} -o ${PI_ENV.dir}/pi-env.tgz
  echo "${PI_ENV.sha512}  ${PI_ENV.dir}/pi-env.tgz" | sha512sum -c - >/dev/null
  tar -xzf ${PI_ENV.dir}/pi-env.tgz -C ${PI_ENV.dir} package/bin/pi-env-linux-$arch/pi-env
  mv ${PI_ENV.dir}/package/bin/pi-env-linux-$arch/pi-env ${DAEMON}.tmp
  chmod +x ${DAEMON}.tmp
  mv ${DAEMON}.tmp ${DAEMON}
fi`;

const MachineTypeId = "~alchemy/Pi/Machine" as const;

/**
 * The key of a conversation's sandbox: one per conversation of one harness
 * instance. Conversation ids repeat from one instance to the next, so the
 * key carries both.
 *
 * @internal
 */
export const sandboxKey = (instanceId: string, conversationId: number | string): string =>
  `pi-${instanceId
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(-24)}-${conversationId}`;

/**
 * Tools run on this machine, in `cwd` or the conversation's own working
 * directory, in place of a sandbox. Needs Node or Bun (a Fly Machine, an
 * ECS task, a container).
 *
 * @layer
 * @provides AI.Sandboxes
 */
export const LocalEnv = (options: { readonly cwd: string }): Layer.Layer<Sandboxes> => {
  const unsupported = () =>
    Effect.fail(
      new EnvError({
        operation: "exec",
        code: "unknown",
        message: "Pi.LocalEnv is this machine: it has no sandbox handle",
      }),
    );
  return Layer.succeed(Sandboxes, {
    // Pi reads the machine's own environment off the handle; no daemon runs.
    open: () =>
      Effect.succeed({
        [MachineTypeId]: options.cwd,
        exec: unsupported,
        start: unsupported,
      } as SandboxHandle),
    suspend: () => Effect.void,
    remove: () => Effect.void,
  });
};

/**
 * Builds each tool call's Pi `ExecutionEnv` from the conversation's
 * sandbox: installs the daemon once per sandbox handle, then talks to it.
 *
 * @internal
 */
export const makeEnvFor = (sandboxes: Sandboxes["Service"]) => {
  const installed = new WeakSet<object>();
  return (
    target: EnvTarget,
    /** Added to the environment of every command the conversation runs. */
    shellEnv?: Readonly<Record<string, string>>,
  ): Effect.Effect<ExecutionEnv, EnvError, RuntimeContext> =>
    Effect.gen(function* () {
      const sandbox = yield* sandboxes.open(sandboxKey(target.instanceId, target.conversationId));
      if (MachineTypeId in sandbox) {
        const { NodeExecutionEnv } = yield* Effect.tryPromise(
          () => import("@earendil-works/pi-durable/env/node"),
        );
        return new NodeExecutionEnv({
          cwd: target.cwd ?? (sandbox[MachineTypeId] as string),
          ...(shellEnv === undefined ? {} : { shellEnv: { ...shellEnv } }),
        }) as ExecutionEnv;
      }
      if (!installed.has(sandbox)) {
        const result = yield* sandbox.exec(["sh", "-c", INSTALL]);
        if (result.exitCode !== 0) {
          return yield* new EnvError({
            operation: "open",
            code: "unknown",
            message: `pi-env install exited ${result.exitCode}`,
          });
        }
        installed.add(sandbox);
      }
      const run = Effect.runPromiseWith(yield* Effect.context<RuntimeContext>());
      const connection = new StreamConnection(
        openDaemon(sandbox, { daemon: DAEMON, dir: PI_ENV.dir }, run),
      );
      // The daemon reports its user's home, which differs between sandbox platforms.
      const cwd =
        target.cwd ?? (yield* Effect.tryPromise(async () => (await connection.info()).home));
      return new RemoteExecutionEnv({
        connection: connection as unknown as Connection,
        id: `alchemy-sandbox:${target.conversationId}`,
        cwd,
        ...(shellEnv === undefined ? {} : { shellEnv: { ...shellEnv } }),
      });
    }).pipe(
      Effect.mapError(
        (cause) =>
          new EnvError({
            operation: "open",
            code: "unknown",
            message: `Sandbox: ${messageOf(cause)}`,
          }),
      ),
    );
};
