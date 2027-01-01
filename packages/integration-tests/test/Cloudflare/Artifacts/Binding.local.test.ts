import * as path from "node:path";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as Redacted from "effect/Redacted";
import ArtifactsEffectWorker from "./fixtures/effect-worker.ts";
import { git, pushHistory } from "./fixtures/git.ts";
import ArtifactsReadWorker from "./fixtures/read-worker.ts";
import { AsyncWorker } from "./fixtures/stack.ts";

const { test } = Test.make({ providers: Cloudflare.providers(), dev: true });

const request = <T = unknown>(worker: string, route: string, method: "get" | "post" | "del") =>
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient;
    const response = yield* http[method](new URL(route, worker));
    if (response.status !== 200) {
      throw new Error(`${method} ${route}: ${response.status} ${yield* response.text}`);
    }
    return (yield* response.json) as T;
  });

test.provider(
  "pushes and clones a local repo shared by async, read-write and read-only Workers",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { asyncUrl, effectUrl, readUrl } = yield* stack.deploy(
        Effect.gen(function* () {
          const asyncWorker = yield* AsyncWorker;
          const effectWorker = yield* ArtifactsEffectWorker;
          const readWorker = yield* ArtifactsReadWorker;
          return {
            readUrl: readWorker.url.as<string>(),
            asyncUrl: asyncWorker.url.as<string>(),
            effectUrl: effectWorker.url.as<string>(),
          };
        }),
      );
      for (const url of [asyncUrl, effectUrl, readUrl]) {
        expect(url).toMatch(/^http:\/\/localhost:\d+$/);
      }
      const name = "binding-proof";
      const remove = request<{ deleted: boolean }>(asyncUrl, `/delete?name=${name}`, "del");
      yield* remove;
      const created = yield* request<{ remote: string; hasToken: boolean }>(
        asyncUrl,
        `/create?name=${name}`,
        "post",
      );
      yield* Effect.addFinalizer((exit) =>
        Exit.isFailure(exit) ? remove.pipe(Effect.orDie) : Effect.void,
      );
      expect(created.remote).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/git\//);
      expect(created.hasToken).toBe(true);
      expect(yield* request(effectUrl, "/list", "get")).toMatchObject({
        names: [name],
      });

      const token = yield* request<{ id: string; plaintext: string; remote: string }>(
        effectUrl,
        `/token?name=${name}&scope=write`,
        "post",
      );
      expect(token.remote).toBe(created.remote);
      const credential = Redacted.make(token.plaintext);
      yield* pushHistory(created.remote, credential);

      const commits = yield* request<Array<{ hash: string; message: string; parents: string[] }>>(
        readUrl,
        `/log?name=${name}&ref=main`,
        "get",
      );
      expect(commits.map((commit) => commit.message)).toEqual(["second", "first"]);
      expect(commits[0]!.parents).toEqual([commits[1]!.hash]);
      const older = yield* request(
        readUrl,
        `/read-file?name=${name}&ref=${commits[1]!.hash}&path=data.json`,
        "get",
      );
      expect(older).toMatchObject({ text: '{"v":1}' });

      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-artifacts-clone-" });
      yield* git(dir, ["clone", "--depth=1", created.remote, "."], credential);
      expect(yield* fs.readFileString(path.join(dir, "data.json"))).toBe('{"v":2}');
      const listRefs = git(dir, ["ls-remote", "origin", "refs/heads/main"], credential);
      yield* listRefs;
      expect(yield* request(effectUrl, `/revoke?name=${name}&id=${token.id}`, "post")).toEqual({
        revoked: true,
      });
      expect((yield* Effect.flip(listRefs))._tag).toBe("GitFailed");
      // Distinguish an authentication failure from a listener that stopped serving.
      const denied = yield* HttpClient.get(`${created.remote}/info/refs?service=git-upload-pack`, {
        headers: { authorization: `Bearer ${token.plaintext}` },
      });
      expect(denied.status).toBe(401);
      yield* denied.text;

      expect((yield* remove).deleted).toBe(true);
      expect(yield* request(readUrl, `/get?name=${name}`, "get")).toEqual({
        found: false,
        code: "NOT_FOUND",
      });
      expect(yield* request(asyncUrl, "/list", "get")).toMatchObject({ total: 0 });
    }).pipe(Effect.scoped, Effect.ensuring(stack.destroy().pipe(Effect.orDie))),
  { tags: ["provider:cloudflare", "provider:cloudflare:artifacts", "local"], timeout: 60_000 },
);

test.provider(
  "remote opts out by binding name without changing the deployed descriptor",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const plan = yield* stack.plan(
        Cloudflare.Worker("RemoteRepos", {
          main: path.resolve(import.meta.dirname, "fixtures/async-worker.ts"),
          env: {
            REPOS: Cloudflare.Artifacts.Namespace("Source", { namespace: "templates" }).pipe(
              Alchemy.remote(),
            ),
          },
        }),
      );
      const remote = plan.resources.RemoteRepos?.bindings.find(
        (binding) => binding.sid === "REPOS",
      );
      expect(remote?.data).toMatchObject({ devRemote: { REPOS: true } });
      expect(remote?.data.bindings).toEqual([
        { type: "artifacts", name: "REPOS", namespace: "templates" },
      ]);
      yield* stack.destroy();
    }),
  { tags: ["provider:cloudflare", "provider:cloudflare:artifacts", "local"] },
);
