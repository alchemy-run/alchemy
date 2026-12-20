import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, unlink, writeFile, readFile } from "node:fs/promises";
import { createConnection } from "node:net";
import path from "node:path";
import { promisify } from "node:util";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { vi } from "vitest";
import * as Artifacts from "../../bindings/Artifacts.ts";
import * as RuntimeServices from "../../RuntimeServices.ts";
import * as Workerd from "../../workerd/Workerd.ts";
import {
  configProvider,
  localRuntimeLayer,
  makeTempDirectory,
  startTestWorker,
} from "../helpers/runtime.ts";

const script = `export default { async fetch(request, env) {
  const {op, name = "project", scope = "write", token, binding = "REPOS"} = await request.json();
  const repos = env[binding];
  try {
    switch (op) {
      case "create": return Response.json(await repos.create(name));
      case "get": return Response.json(await (await repos.get(name)).info());
      case "token": return Response.json(await (await repos.get(name)).createToken(scope));
      case "revoke": return Response.json(await (await repos.get(name)).revokeToken(token));
      case "fork": return Response.json(await (await repos.get(name)).fork("copy"));
      case "history": {
        const repo = await repos.get(name);
        const [entry] = await repo.log({ref:"main"});
        const commit = await repo.readCommit(entry.hash);
        const [file] = await repo.readTree(commit.treeHash);
        const blob = await repo.readBlob(file.hash);
        return Response.json({author:commit.author.name, name:file.name, text:await blob.text()});
      }
      case "replace": {
        const previous = await repos.get(name);
        await repos.delete(name);
        await repos.create(name);
        return Response.json(await previous.info());
      }
      case "read": {
        const repo = await repos.get(name);
        const file = await repo.readFile({ ref: "main", path: "file.txt" });
        return Response.json(await file.text());
      }
      case "delete": return Response.json(await repos.delete(name));
      case "import": return Response.json(await repos.import({source:{url:"file:///invalid"},target:{name}}));
    }
  } catch (error) { return Response.json({code: error.code, message: error.message}, {status: 400}); }
} };`;

const start = (bindings = [Artifacts.local("REPOS", "templates")]) =>
  Effect.gen(function* () {
    const worker = yield* startTestWorker({
      name: "artifacts-local",
      compatibilityDate: "2026-09-03",
      compatibilityFlags: [],
      modules: [{ name: "main.js", type: "ESModule", content: script }],
      bindings,
    });
    return <T>(op: string, extra = {}) =>
      worker.fetchJson<T>("/", {
        method: "POST",
        body: JSON.stringify({ op, ...extra }),
      });
  });

const exec = promisify(execFile);
const git = (cwd: string, token: string, ...args: string[]) =>
  exec("git", args, {
    cwd,
    env: {
      PATH: process.env.PATH,
      HOME: cwd,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "http.extraHeader",
      GIT_CONFIG_VALUE_0: `Authorization: Bearer ${token}`,
    },
  });

const listening = (remote: string) =>
  Effect.promise(
    () =>
      new Promise<boolean>((resolve) => {
        const socket = createConnection(Number(new URL(remote).port), "127.0.0.1");
        socket.once("connect", () => {
          socket.destroy();
          resolve(true);
        });
        socket.once("error", () => resolve(false));
      }),
  );

const diskLayer = (directory: string) =>
  RuntimeServices.layerRuntime({
    api: { accountId: Effect.die("Unexpected Cloudflare account lookup") },
    storage: { directory },
  }).pipe(
    Layer.provide(configProvider()),
    Layer.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer)),
  );

const gitStatus = (remote: string, service: string, token: string) =>
  Effect.promise(async () => {
    const res = await fetch(`${remote}/info/refs?service=${service}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    await res.body?.cancel();
    return res.status;
  });

describe("local Artifacts", () => {
  it.live("reopens a stopped namespace on the next Worker bind", () =>
    Effect.gen(function* () {
      const workerd = yield* Workerd.Workerd;
      const serve = workerd.serve;
      let pid: number | undefined;
      const exited = Promise.withResolvers<void>();
      const observer = vi.spyOn(workerd, "serve").mockImplementation((config, args, options) => {
        if (!config.sockets?.some((socket) => socket.name === "git"))
          return serve(config, args, options);
        return serve(config, args, {
          ...options,
          onStarted: (started) => {
            pid = started;
            options?.onStarted?.(started);
          },
          onExit: (exit) => {
            options?.onExit?.(exit);
            exited.resolve();
          },
        });
      });
      try {
        const request = yield* start();
        const repo = yield* request<{ id: string; remote: string }>("create");
        const { plaintext } = yield* request<{ plaintext: string }>("token", { scope: "read" });
        if (!pid) throw new Error("The namespace host did not start");
        process.kill(pid, "SIGKILL");
        yield* Effect.promise(() => exited.promise).pipe(Effect.timeout("5 seconds"));
        const reopened = yield* start();
        expect(yield* reopened("get")).toMatchObject({ id: repo.id, remote: repo.remote });
        expect(yield* gitStatus(repo.remote, "git-upload-pack", plaintext)).toBe(200);
      } finally {
        observer.mockRestore();
      }
    }).pipe(Effect.scoped, Effect.provide(localRuntimeLayer)),
  );

  it.live("refuses a second owner without interrupting the first", () =>
    Effect.gen(function* () {
      const directory = yield* makeTempDirectory();
      yield* Effect.gen(function* () {
        const request = yield* start();
        const repo = yield* request<{ id: string }>("create");
        const other = yield* Effect.flip(
          start().pipe(Effect.scoped, Effect.provide(Layer.fresh(diskLayer(directory)))),
        );
        expect(other.message).toContain("already in use");
        expect(yield* request("get")).toMatchObject({ id: repo.id });
      }).pipe(Effect.scoped, Effect.provide(diskLayer(directory)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("releases the Git port and retries after startup fails", () =>
    Effect.gen(function* () {
      const directory = yield* makeTempDirectory();
      const id = createHash("sha256").update("templates").digest("hex").slice(0, 32);
      const root = path.join(directory, "artifacts", id);
      const blocked = path.join(root, "git");
      yield* Effect.promise(async () => {
        await mkdir(root, { recursive: true });
        await writeFile(blocked, "occupied");
      });
      yield* Effect.gen(function* () {
        const error = yield* Effect.flip(start());
        expect(error.message).toContain("Cannot start local Artifacts");
        const port = yield* Effect.promise(() => readFile(path.join(root, "git-port"), "utf8"));
        expect(yield* listening(`http://127.0.0.1:${port}`)).toBe(false);
        yield* Effect.promise(() => unlink(blocked));
        const request = yield* start();
        expect(yield* request("create")).toHaveProperty("id");
      }).pipe(Effect.scoped, Effect.provide(diskLayer(directory)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("restricts a read token to fetching and to its own repository", () =>
    Effect.gen(function* () {
      const request = yield* start();
      const first = yield* request<{ remote: string }>("create");
      const second = yield* request<{ remote: string }>("create", { name: "other" });
      const { plaintext } = yield* request<{ plaintext: string }>("token", { scope: "read" });
      expect(yield* gitStatus(first.remote, "git-upload-pack", plaintext)).toBe(200);
      expect(yield* gitStatus(first.remote, "git-receive-pack", plaintext)).toBe(403);
      expect(yield* gitStatus(second.remote, "git-upload-pack", plaintext)).toBe(401);
    }).pipe(Effect.scoped, Effect.provide(localRuntimeLayer)),
  );

  it.live("shares a namespace across bindings and isolates other namespaces", () =>
    Effect.gen(function* () {
      const request = yield* start([
        Artifacts.local("REPOS", "templates"),
        Artifacts.local("ALIAS", "templates"),
        Artifacts.local("OTHER", "other"),
      ]);
      expect(yield* request("get")).toMatchObject({ code: "NOT_FOUND" });
      const repo = yield* request<{ id: string }>("create");
      expect(repo.id).toBeTruthy();
      expect(yield* request("get", { binding: "ALIAS" })).toMatchObject({ id: repo.id });
      expect(yield* request("create")).toMatchObject({ code: "ALREADY_EXISTS" });
      expect(yield* request("get", { binding: "OTHER" })).toMatchObject({ code: "NOT_FOUND" });
      expect(yield* request("import", { name: "bad" })).toMatchObject({ code: "INVALID_INPUT" });
      expect(yield* request("replace")).toMatchObject({ code: "NOT_FOUND" });
      expect(yield* request("get")).not.toMatchObject({ id: repo.id });
      expect(yield* request("delete")).toBe(true);
      expect(yield* request("get", { binding: "ALIAS" })).toMatchObject({ code: "NOT_FOUND" });
    }).pipe(Effect.scoped, Effect.provide(localRuntimeLayer)),
  );

  it.live(
    "reopens the Git history and tokens on disk and releases the listener on shutdown",
    () =>
      Effect.gen(function* () {
        const directory = yield* makeTempDirectory();
        const cwd = yield* makeTempDirectory();
        const layer = diskLayer(directory);
        const { repo, token } = yield* Effect.gen(function* () {
          const request = yield* start();
          const repo = yield* request<{ id: string; remote: string }>("create");
          expect(repo.remote).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/git\/templates\/project.git$/);
          const token = yield* request<{ id: string; plaintext: string }>("token");
          yield* Effect.promise(async () => {
            const run = (...args: string[]) => git(cwd, token.plaintext, ...args);
            await run("init", "--initial-branch=main");
            await writeFile(`${cwd}/file.txt`, "hello");
            await run("add", "file.txt");
            await run(
              "-c",
              "user.name=Test",
              "-c",
              "user.email=test@example.test",
              "commit",
              "-m",
              "first",
            );
            await run("push", repo.remote, "main");
          });
          expect(yield* request("history")).toEqual({
            author: "Test",
            name: "file.txt",
            text: "hello",
          });
          yield* request("fork");
          expect(yield* request("read", { name: "copy" })).toBe("hello");
          return { repo, token };
        }).pipe(Effect.scoped, Effect.provide(layer));
        expect(yield* listening(repo.remote)).toBe(false);
        yield* Effect.gen(function* () {
          const request = yield* start();
          const reopened = yield* request<{ id: string; remote: string }>("get");
          expect(reopened.id).toBe(repo.id);
          expect(yield* request("read")).toBe("hello");
          yield* Effect.promise(() =>
            git(cwd, token.plaintext, "clone", "--depth=1", reopened.remote, "clone"),
          );
          expect(yield* request("revoke", { token: token.id })).toBe(true);
          const status = yield* gitStatus(reopened.remote, "git-upload-pack", token.plaintext);
          expect(status).toBe(401);
        }).pipe(Effect.scoped, Effect.provide(layer));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    { timeout: 60_000 },
  );
});
