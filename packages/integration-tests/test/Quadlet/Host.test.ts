import { createServer } from "node:net";
import * as Quadlet from "@alchemy.run/quadlet";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { inMemoryState } from "alchemy/State";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schedule from "effect/Schedule";
import { LONG_RUNNING, loadState, run, tags, userDirectory } from "./systemd.ts";

const { test } = Test.make({ providers: Quadlet.providers(), state: inMemoryState() });

/** A port nothing listens on: bind port 0, read it back, and release it. */
const freePort = Effect.acquireUseRelease(
  Effect.callback<ReturnType<typeof createServer>>((resume) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => resume(Effect.succeed(server)));
  }),
  (server) => Effect.succeed((server.address() as { port: number }).port),
  (server) => Effect.sync(() => void server.close()),
);

/**
 * A throwaway `sshd` on 127.0.0.1 that accepts one generated client key, run as
 * the current user. Its host key is returned as a `known_hosts` line, so the
 * test pins it instead of touching the user's own `known_hosts`.
 */
const throwawaySshd = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "aqd-test-" });
  const port = yield* freePort;
  const user = (yield* run(["id", "-un"])).stdout;
  const sshd = (yield* run(["sh", "-c", "command -v sshd"])).stdout;
  expect(sshd).not.toBe("");

  const hostKey = path.join(dir, "host_key");
  const clientKey = path.join(dir, "client_key");
  for (const key of [hostKey, clientKey]) {
    yield* run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", key]);
  }
  yield* fs.copyFile(`${clientKey}.pub`, path.join(dir, "authorized_keys"));
  yield* fs.writeFileString(
    path.join(dir, "sshd_config"),
    [
      `Port ${port}`,
      "ListenAddress 127.0.0.1",
      `HostKey ${hostKey}`,
      `AuthorizedKeysFile ${path.join(dir, "authorized_keys")}`,
      `PidFile ${path.join(dir, "sshd.pid")}`,
      "UsePAM no",
      "PasswordAuthentication no",
      "PubkeyAuthentication yes",
      "StrictModes no",
      "LogLevel ERROR",
    ].join("\n"),
  );
  const configFile = path.join(dir, "ssh_config");
  yield* fs.writeFileString(
    configFile,
    `Host *\n  IdentityFile ${clientKey}\n  IdentitiesOnly yes\n`,
  );

  // The child is stopped when the test's scope closes.
  yield* spawner.spawn(
    ChildProcess.make(
      sshd,
      ["-D", "-E", path.join(dir, "sshd.log"), "-f", path.join(dir, "sshd_config")],
      {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      },
    ),
  );

  const [keyType, keyData] = (yield* fs.readFileString(`${hostKey}.pub`)).trim().split(" ");
  const knownHosts = `[127.0.0.1]:${port} ${keyType} ${keyData}`;
  const wrongKnownHosts = `[127.0.0.1]:${port} ${(yield* fs.readFileString(`${clientKey}.pub`)).trim().split(" ").slice(0, 2).join(" ")}`;

  // Ready once a login succeeds.
  yield* run([
    "ssh",
    "-F",
    configFile,
    "-p",
    String(port),
    "-o",
    "BatchMode=yes",
    "-o",
    "StrictHostKeyChecking=no",
    "-o",
    "UserKnownHostsFile=/dev/null",
    `${user}@127.0.0.1`,
    "true",
  ]).pipe(
    Effect.flatMap((result) =>
      result.exitCode === 0 ? Effect.void : Effect.fail(`sshd is not accepting logins yet`),
    ),
    Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 30 }),
  );

  return { port, user, configFile, knownHosts, wrongKnownHosts };
});

const refusedWith = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.as(undefined),
    Effect.catchCause((cause) => Effect.succeed(Cause.pretty(cause))),
  );

test.provider(
  "deploys a user container to a host over SSH, pins its key, and enables lingering on request",
  (stack) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* userDirectory;
      const sshd = yield* throwawaySshd;
      const name = `alchemy-test-quadlet-host-${stack.stage}`.toLowerCase();
      const file = path.join(directory, `${name}.container`);

      const linger = () =>
        run(["loginctl", "show-user", sshd.user, "--property=Linger", "--value"]).pipe(
          Effect.map((result) => result.stdout),
        );
      const lingerBefore = yield* linger();
      // Leave the machine as the test found it.
      yield* Effect.addFinalizer(() =>
        lingerBefore === "no"
          ? run(["loginctl", "disable-linger", sshd.user]).pipe(Effect.ignore)
          : Effect.void,
      );

      const deploy = (options: { environment: string; lingering?: boolean; knownHosts?: string }) =>
        Quadlet.Container("remote", {
          name,
          image: "docker.io/library/alpine:3",
          container: { Exec: LONG_RUNNING, Environment: [options.environment] },
          scope: "user",
          running: false,
          linger: options.lingering,
          host: {
            address: "127.0.0.1",
            port: sshd.port,
            user: sshd.user,
            knownHosts: options.knownHosts ?? sshd.knownHosts,
            configFile: sshd.configFile,
          },
        });

      yield* stack.destroy();

      // A host key that is not the pinned one is refused before anything is written.
      const mismatch = yield* refusedWith(
        stack.deploy(deploy({ environment: "A=1", knownHosts: sshd.wrongKnownHosts })),
      );
      expect(mismatch).toContain("Host key verification failed");
      expect(yield* fs.exists(file)).toBe(false);

      // A user unit that would die when the SSH session closes is refused.
      if (lingerBefore === "no") {
        const refusal = yield* refusedWith(stack.deploy(deploy({ environment: "A=1" })));
        expect(refusal).toContain("does not linger");
        expect(yield* fs.exists(file)).toBe(false);
      }

      const first = yield* stack.deploy(deploy({ environment: "A=1", lingering: true }));
      expect(first.host?.address).toBe("127.0.0.1");
      expect(first.host?.port).toBe(sshd.port);
      expect(first.path).toBe(file);
      expect(yield* fs.readFileString(file)).toContain("Environment=A=1");
      expect(yield* loadState(first.unitName)).toBe("loaded");
      expect(yield* linger()).toBe("yes");

      expect(
        (yield* stack.plan(deploy({ environment: "A=1", lingering: true }))).resources.remote
          ?.action,
      ).toBe("noop");

      yield* stack.deploy(deploy({ environment: "A=2", lingering: true }));
      expect(yield* fs.readFileString(file)).toContain("Environment=A=2");

      yield* stack.destroy();
      expect(yield* fs.exists(file)).toBe(false);
      expect(yield* loadState(first.unitName)).toBe("not-found");
    }),
  { tags: tags("host"), timeout: 180_000 },
);

test.provider(
  "copies a manifest to a host over SSH and removes it with the unit",
  (stack) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const sshd = yield* throwawaySshd;

      const lingerBefore = (yield* run([
        "loginctl",
        "show-user",
        sshd.user,
        "--property=Linger",
        "--value",
      ])).stdout;
      yield* Effect.addFinalizer(() =>
        lingerBefore === "no"
          ? run(["loginctl", "disable-linger", sshd.user]).pipe(Effect.ignore)
          : Effect.void,
      );

      const deploy = (message: string) =>
        Quadlet.Kube("staged", {
          yaml: {
            apiVersion: "v1",
            kind: "Pod",
            metadata: { name: `alchemy-test-staged-${stack.stage}`.toLowerCase() },
            spec: {
              containers: [{ name: "main", image: "docker.io/library/alpine:3", args: [message] }],
            },
          },
          scope: "user",
          running: false,
          linger: true,
          host: {
            address: "127.0.0.1",
            port: sshd.port,
            user: sshd.user,
            knownHosts: sshd.knownHosts,
            configFile: sshd.configFile,
          },
        });

      yield* stack.destroy();

      const first = yield* stack.deploy(deploy("one"));
      expect(first.stagePath).toBeDefined();
      expect(yield* fs.readFileString(`${first.stagePath}/play.yaml`)).toContain('"one"');
      expect(yield* fs.readFileString(first.path)).toContain(`Yaml=${first.stagePath}/play.yaml`);

      // A changed manifest is copied again, over the old directory.
      const second = yield* stack.deploy(deploy("two"));
      expect(second.stagePath).toBe(first.stagePath);
      expect(yield* fs.readFileString(`${first.stagePath}/play.yaml`)).toContain('"two"');

      yield* stack.destroy();
      expect(yield* fs.exists(first.path)).toBe(false);
      expect(yield* fs.exists(first.stagePath!)).toBe(false);
    }),
  { tags: tags("host"), timeout: 180_000 },
);
