import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Modal from "@alchemy.run/modal";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import WorkspaceApi from "./fixtures/workspaces/Modal.ts";

const providers = Layer.mergeAll(
  Cloudflare.providers(),
  Modal.providers(),
  // The Worker acts with the deployer's Modal token, which works on every plan.
  Modal.DeployerHostIdentity,
);
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers });

const Stack = Alchemy.Stack(
  "AIWorkspaceStack",
  { providers, state: Cloudflare.state() },
  Effect.gen(function* () {
    const api = yield* WorkspaceApi;
    return { url: api.url.as<string>() };
  }),
);

// The first deploy builds the base image on Modal.
const stack = beforeAll(deploy(Stack), { timeout: 600_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 600_000 });

const tags = ["provider:cloudflare", "provider:modal", "live"];

type Exec = { readonly exitCode: number; readonly stdout: string; readonly stderr: string };

/** Call the fixture; retries ride through a fresh workers.dev URL. */
const call = <A = { ok: true }>(key: string, action: string, body: unknown = {}) =>
  Effect.gen(function* () {
    const { url } = yield* stack;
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

const exec = (key: string, command: string) => call<Exec>(key, "exec", { command });

/** A key of this test's own, on the stage's deployment. */
const keyOf = (name: string) => `${name}-${Date.now().toString(36)}`;

test(
  "gives a new sandbox the files a command wrote in the one before it",
  Effect.gen(function* () {
    const key = keyOf("lost");
    yield* Effect.gen(function* () {
      const wrote = yield* exec(
        key,
        [
          "mkdir -p /workspace/src /workspace/node_modules /workspace/bin",
          "echo one > /workspace/src/a.txt",
          "echo two > /workspace/src/b.txt",
          "printf '#!/bin/sh\\necho ran\\n' > /workspace/bin/run && chmod 755 /workspace/bin/run",
          "ln -s src/a.txt /workspace/link",
          "echo dependency > /workspace/node_modules/dep.js",
          "echo elsewhere > /root/outside.txt",
        ].join(" && "),
      );
      expect(wrote).toMatchObject({ exitCode: 0 });
      // A file a later command removes is removed from the store too.
      expect(yield* exec(key, "rm /workspace/src/b.txt")).toMatchObject({ exitCode: 0 });

      // Modal ends the sandbox, and keeps nothing of it.
      yield* call(key, "lose");

      const found = yield* exec(
        key,
        [
          "cat /workspace/src/a.txt",
          "/workspace/bin/run",
          "readlink /workspace/link",
          "ls /workspace/src",
          "ls /workspace/node_modules /root/outside.txt 2>&1 | grep -c 'No such file'",
        ].join("; "),
      );
      // The directory came back with its modes and links. What was outside it,
      // or in an excluded directory, went with the sandbox.
      expect(found.stdout).toBe("one\nran\nsrc/a.txt\na.txt\n2\n");
    }).pipe(Effect.ensuring(Effect.ignore(call(key, "remove"))));
  }),
  { tags, timeout: 300_000 },
);

test(
  "leaves what git ignores in the sandbox, and keeps the repository",
  Effect.gen(function* () {
    const key = keyOf("ignored");
    yield* Effect.gen(function* () {
      const made = yield* exec(
        key,
        [
          "mkdir -p /workspace/app/src /workspace/app/dist && cd /workspace/app",
          "git init -q . && printf 'dist/\\n.env\\n' > .gitignore",
          "echo source > src/index.ts && echo built > dist/index.js && echo secret > .env",
          "git add -A && git -c user.name=alchemy -c user.email=alchemy@example.com commit -qm first",
          "echo untracked > notes.md",
        ].join(" && "),
      );
      expect(made).toMatchObject({ exitCode: 0 });

      yield* call(key, "lose");

      const found = yield* exec(
        key,
        [
          "cd /workspace/app",
          "cat src/index.ts notes.md",
          "ls dist .env 2>&1 | grep -c 'No such file'",
          "git log --format=%s",
          "git status --short",
        ].join("; "),
      );
      // Tracked and untracked files came back with the repository's history.
      // What `.gitignore` names went with the sandbox.
      expect(found.stdout).toBe("source\nuntracked\n2\nfirst\n?? notes.md\n");
    }).pipe(Effect.ensuring(Effect.ignore(call(key, "remove"))));
  }),
  { tags, timeout: 300_000 },
);

test(
  "reads and writes a workspace's files in the store, and gives a sandbox what was written there",
  Effect.gen(function* () {
    const key = keyOf("stored");
    yield* Effect.gen(function* () {
      // Before any command: no sandbox is started for either call.
      yield* call(key, "write", { path: "/workspace/notes.md", text: "written first\n" });
      expect(yield* call(key, "read", { path: "/workspace/notes.md" })).toEqual({
        text: "written first\n",
      });

      // The first command finds it, and what it writes is readable after the sandbox is gone.
      const ran = yield* exec(key, "cat /workspace/notes.md && echo by a command > /workspace/out");
      expect(ran).toMatchObject({ exitCode: 0, stdout: "written first\n" });
      yield* call(key, "lose");
      expect(yield* call(key, "read", { path: "/workspace/out" })).toEqual({
        text: "by a command\n",
      });

      // `remove` forgets the files with the sandbox.
      yield* call(key, "remove");
      expect(
        yield* exec(key, "ls /workspace/notes.md /workspace/out 2>&1 | grep -c 'No such'"),
      ).toMatchObject({ stdout: "2\n" });
    }).pipe(Effect.ensuring(Effect.ignore(call(key, "remove"))));
  }),
  { tags, timeout: 300_000 },
);
