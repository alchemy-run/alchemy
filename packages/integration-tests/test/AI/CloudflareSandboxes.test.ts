import * as Cloudflare from "@alchemy.run/cloudflare";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schedule from "effect/Schedule";
import SnapshotApi from "./fixtures/sandboxes/Snapshot.ts";
import WorkspaceApi from "./fixtures/sandboxes/Workspace.ts";
import { conformance } from "./workspaces/conformance.ts";

const providers = Cloudflare.providers();
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers });

const Stack = Alchemy.Stack(
  "AICloudflareSandboxesStack",
  { providers, state: Cloudflare.state() },
  Effect.gen(function* () {
    const snapshot = yield* SnapshotApi;
    const workspace = yield* WorkspaceApi;
    return { snapshot: snapshot.url.as<string>(), workspace: workspace.url.as<string>() };
  }),
);

// The first deploy copies the base image into the account's registry.
const stack = beforeAll(deploy(Stack), { timeout: 600_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack));

const tags = ["provider:cloudflare", "provider:cloudflare:containers", "live"];

type Exec = { readonly exitCode: number; readonly stdout: string; readonly stderr: string };

/** Call the fixture; retries ride through a fresh workers.dev URL and a container still being placed. */
const call = <A = { ok: true }>(
  desk: "snapshot" | "workspace",
  key: string,
  action: string,
  body: unknown = {},
) =>
  Effect.gen(function* () {
    const url = (yield* stack)[desk];
    const client = yield* HttpClient.HttpClient;
    const request = HttpClientRequest.post(`${url}/${key}/${action}`).pipe(
      HttpClientRequest.bodyJsonUnsafe(body),
    );
    const response = yield* HttpClient.filterStatusOk(client)
      .execute(request)
      .pipe(
        Effect.retry({ schedule: Schedule.exponential("500 millis"), times: 8 }),
        // Say what the fixture answered: a bare status hides the cause.
        Effect.catch(() =>
          Effect.flatMap(client.execute(request), (failed) =>
            Effect.flatMap(failed.text, (text) =>
              Effect.die(new Error(`${action} returned ${failed.status}: ${text.slice(0, 2000)}`)),
            ),
          ),
        ),
      );
    return (yield* response.json) as A;
  });

const exec = (
  desk: "snapshot" | "workspace",
  key: string,
  command: string | ReadonlyArray<string>,
  options = {},
) => call<Exec>(desk, key, "exec", { command, options });

/** A key of this test's own, on the stage's deployment. */
const keyOf = (name: string) => `${name}-${Date.now().toString(36)}`;

const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

test(
  "runs commands in a sandbox: exit codes, both streams, argument vectors, cwd, env and timeouts",
  Effect.gen(function* () {
    const key = keyOf("exec");
    yield* Effect.gen(function* () {
      expect(yield* exec("snapshot", key, "echo out; echo err >&2; exit 3")).toEqual({
        exitCode: 3,
        stdout: "out\n",
        stderr: "err\n",
      });
      // An argument vector runs with no shell in between.
      expect((yield* exec("snapshot", key, ["echo", "$HOME; ls"])).stdout).toBe("$HOME; ls\n");
      expect(
        (yield* exec("snapshot", key, 'echo "$PWD $GREETING"', {
          cwd: "/tmp",
          env: { GREETING: "hello" },
        })).stdout,
      ).toBe("/tmp hello\n");
      expect((yield* exec("snapshot", key, "sleep 60", { timeout: 2000 })).exitCode).toBe(124);
      // A sandbox reaches the internet unless it is turned off.
      expect(
        (yield* exec("snapshot", key, "wget -qO- https://example.com | head -c 200")).stdout,
      ).toContain("Example Domain");
    }).pipe(Effect.ensuring(Effect.ignore(call("snapshot", key, "remove"))));
  }),
  { tags, timeout: 180_000 },
);

test(
  "follows a background command's output as it prints, and kills it",
  Effect.gen(function* () {
    const key = keyOf("start");
    yield* Effect.gen(function* () {
      const { output } = yield* call<{ output: string }>("snapshot", key, "start", {
        command: "for i in 1 2 3; do echo line-$i; sleep 1; done; echo done; sleep 301",
        until: "done",
      });
      expect(output).toContain("line-1\nline-2\nline-3\ndone");
      // `30[1]` keeps pgrep from matching this shell's own command line.
      const left = yield* exec(
        "snapshot",
        key,
        "for i in 1 2 3 4 5 6; do pgrep -f 'sleep 30[1]' >/dev/null || exit 0; sleep 0.5; done; exit 1",
      );
      expect(left.exitCode).toBe(0);
    }).pipe(Effect.ensuring(Effect.ignore(call("snapshot", key, "remove"))));
  }),
  { tags, timeout: 180_000 },
);

test(
  "keeps a sandbox's files in a snapshot across a suspend, and removes them",
  Effect.gen(function* () {
    const key = keyOf("files");
    yield* Effect.gen(function* () {
      // Every byte value, past the size one base64 command carries.
      const bytes = Uint8Array.from({ length: 300_000 }, (_, i) => (i * 31) % 256);
      yield* call("snapshot", key, "write", {
        path: "/data/deep/blob.bin",
        base64: toBase64(bytes),
      });
      const read = yield* call<{ base64: string }>("snapshot", key, "read", {
        path: "/data/deep/blob.bin",
      });
      expect(read.base64).toBe(toBase64(bytes));
      const boot = (yield* exec("snapshot", key, "cat /proc/sys/kernel/random/boot_id")).stdout;

      // Suspending twice is the same as once. The next command runs in a new container with the file.
      yield* call("snapshot", key, "suspend");
      yield* call("snapshot", key, "suspend");
      const resumed = yield* exec(
        "snapshot",
        key,
        "cat /proc/sys/kernel/random/boot_id; wc -c </data/deep/blob.bin",
      );
      expect(resumed.stdout).not.toContain(boot.trim());
      expect(resumed.stdout).toContain("300000");

      // Removing twice is the same as once. The next command runs in an empty sandbox.
      yield* call("snapshot", key, "remove");
      yield* call("snapshot", key, "remove");
      const fresh = yield* exec("snapshot", key, "ls /data 2>&1; echo listed");
      expect(fresh.stdout).toContain("listed");
      expect(fresh.stdout).not.toContain("deep");
    }).pipe(Effect.ensuring(Effect.ignore(call("snapshot", key, "remove"))));
  }),
  { tags, timeout: 300_000 },
);

test(
  "saves an idle sandbox by itself, so a container that dies comes back with its files",
  Effect.gen(function* () {
    const key = keyOf("idle");
    yield* Effect.gen(function* () {
      const boot = yield* exec(
        "snapshot",
        key,
        "echo saved >/idle.txt; cat /proc/sys/kernel/random/boot_id",
      );
      // The fixture saves a sandbox 2 seconds after its last command.
      yield* Effect.sleep("8 seconds");
      // Power the container's machine off from inside: the command fails with it.
      yield* Effect.ignore(
        Effect.gen(function* () {
          const { snapshot } = yield* stack;
          const client = yield* HttpClient.HttpClient;
          yield* client.execute(
            HttpClientRequest.post(`${snapshot}/${key}/exec`).pipe(
              HttpClientRequest.bodyJsonUnsafe({ command: "echo o >/proc/sysrq-trigger" }),
            ),
          );
          // The command dies with its machine, and its request may never be answered.
        }).pipe(Effect.timeout("15 seconds")),
      );
      // Nothing suspended it: the next command starts a new container from the snapshot.
      const restored = yield* exec(
        "snapshot",
        key,
        "cat /idle.txt; cat /proc/sys/kernel/random/boot_id",
      ).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("2 seconds"),
          until: (result) => !result.stdout.includes(boot.stdout.trim()),
          times: 10,
        }),
      );
      expect(restored.stdout).toContain("saved\n");
      expect(restored.stdout).not.toContain(boot.stdout.trim());
    }).pipe(Effect.ensuring(Effect.ignore(call("snapshot", key, "remove"))));
  }),
  { tags, timeout: 180_000 },
);

test(
  "keeps a workspace in the sandbox's storage, read and written while its container is stopped",
  Effect.gen(function* () {
    const key = keyOf("workspace");
    yield* Effect.gen(function* () {
      const long = `${"nested/".repeat(20)}file-with-a-name-longer-than-a-tar-header-holds.txt`;
      yield* exec(
        "workspace",
        key,
        `mkdir -p /workspace/src /workspace/node_modules/dep "$(dirname /workspace/${long})" /outside
         printf alpha >/workspace/src/a.txt
         printf dependency >/workspace/node_modules/dep/index.js
         printf long >/workspace/${long}
         ln -s a.txt /workspace/src/link
         chmod 755 /workspace/src/a.txt
         printf outside >/outside/file`,
      );
      yield* call("workspace", key, "suspend");

      // The container is stopped: these are answered from the Durable Object's storage.
      const stored = yield* call<{ base64: string }>("workspace", key, "read", {
        path: "/workspace/src/a.txt",
      });
      expect(atob(stored.base64)).toBe("alpha");
      yield* call("workspace", key, "write", {
        path: "/workspace/src/b.txt",
        base64: btoa("written while stopped"),
      });

      // A new container gets the workspace back, and nothing else: no snapshot is taken.
      const restored = yield* exec(
        "workspace",
        key,
        `cd /workspace && cat src/a.txt src/b.txt ${long} && readlink src/link && stat -c %a src/a.txt
         ls node_modules /outside 2>/dev/null; echo listed`,
      );
      expect(restored.stdout).toContain("alphawritten while stoppedlong");
      expect(restored.stdout).toBe("alphawritten while stoppedlonga.txt\n755\nlisted\n");

      // A file deleted in the container leaves the stored workspace too.
      yield* exec("workspace", key, "rm /workspace/src/a.txt");
      yield* call("workspace", key, "suspend");
      const after = yield* exec("workspace", key, "ls /workspace/src");
      expect(after.stdout).toContain("b.txt");
      expect(after.stdout).not.toContain("a.txt");

      yield* call("workspace", key, "remove");
      const fresh = yield* exec("workspace", key, "ls /workspace 2>/dev/null; echo listed");
      expect(fresh.stdout).toBe("listed\n");
    }).pipe(Effect.ensuring(Effect.ignore(call("workspace", key, "remove"))));
  }),
  { tags, timeout: 300_000 },
);

test(
  "copies a workspace to storage as each command ends, so a container that dies loses nothing",
  Effect.gen(function* () {
    const key = keyOf("sync");
    yield* Effect.gen(function* () {
      const boot = yield* exec(
        "workspace",
        key,
        "mkdir -p /workspace && printf first >/workspace/kept.txt; cat /proc/sys/kernel/random/boot_id",
      );
      // The same size in the same second: a change time alone would not tell them apart.
      yield* exec("workspace", key, "printf again >/workspace/kept.txt");
      // Power the container's machine off at once: nothing was idle long enough to be saved.
      yield* Effect.ignore(
        Effect.gen(function* () {
          const { workspace } = yield* stack;
          const client = yield* HttpClient.HttpClient;
          yield* client.execute(
            HttpClientRequest.post(`${workspace}/${key}/exec`).pipe(
              HttpClientRequest.bodyJsonUnsafe({ command: "echo o >/proc/sysrq-trigger" }),
            ),
          );
          // The command dies with its machine, and its request may never be answered.
        }).pipe(Effect.timeout("15 seconds")),
      );
      const restored = yield* exec(
        "workspace",
        key,
        "cat /workspace/kept.txt; echo; cat /proc/sys/kernel/random/boot_id",
      ).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("2 seconds"),
          until: (result) => !result.stdout.includes(boot.stdout.trim()),
          times: 10,
        }),
      );
      expect(restored.stdout).not.toContain(boot.stdout.trim());
      expect(restored.stdout.split("\n")[0]).toBe("again");
    }).pipe(Effect.ensuring(Effect.ignore(call("workspace", key, "remove"))));
  }),
  { tags, timeout: 180_000 },
);

// Every pairing passes the cases every platform's workspaces pass.
describe.sequential("AICloudflare.Sandboxes with AICloudflare.SnapshotWorkspaces", () => {
  conformance({
    test,
    url: Effect.map(stack, ({ snapshot }) => snapshot),
    lasting: true,
    tags,
    timeout: 180_000,
  });
});

describe.sequential("AICloudflare.Sandboxes with AICloudflare.DurableObjectWorkspaces", () => {
  conformance({
    test,
    url: Effect.map(stack, ({ workspace }) => workspace),
    lasting: true,
    tags,
    timeout: 180_000,
  });
});
