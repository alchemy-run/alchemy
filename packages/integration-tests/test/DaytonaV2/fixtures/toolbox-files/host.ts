import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import type { WatchFilesEvent } from "@distilled.cloud/daytona/v2/Toolbox";
import * as Gateway from "alchemy/Gateway";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { NodeImage } from "../bindings/resources.ts";
import { FilesTarget } from "./resources.ts";

/** A small public repository the `git` route clones (default branch `master`). */
export const HelloWorldRepo = "https://github.com/octocat/Hello-World";

type FsEvent = Extract<WatchFilesEvent, { event: "fs" }>;

/**
 * A deployed host exercising `files`, `fs` and `git` on a stack-owned target
 * sandbox through `ConnectSandbox`, one route per behavior. Each route works
 * in its own directory and removes it when it ends, pass or fail.
 */
export default class ToolboxFilesHost extends DaytonaV2.Sandbox<ToolboxFilesHost>()(
  "ToolboxFilesHost",
  { image: NodeImage, main: import.meta.url, public: true },
  Effect.gen(function* () {
    const target = yield* DaytonaV2.ConnectSandbox(FilesTarget);

    /** Run `body` in a fresh `dir`, removed when it ends. */
    const inDir = <A, E, R>(dir: string, body: Effect.Effect<A, E, R>) =>
      target.files.remove(dir).pipe(
        Effect.catchTag("FileNotFound", () => Effect.void),
        Effect.andThen(body),
        Effect.ensuring(target.files.remove(dir).pipe(Effect.ignore)),
      );

    const files = (dir: string) =>
      Effect.gen(function* () {
        yield* target.files.makeDir(dir, { mode: "750" });
        const dirInfo = yield* target.files.stat(dir);
        const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
        yield* target.files.write(`${dir}/a.txt`, "hello files");
        yield* target.files.write(`${dir}/b.bin`, bytes);
        const text = yield* target.files.readText(`${dir}/a.txt`);
        const read = yield* target.files.read(`${dir}/b.bin`);
        const listed = yield* target.files.list(dir);
        const info = yield* target.files.stat(`${dir}/a.txt`);
        const missing = yield* target.files.readText(`${dir}/missing.txt`).pipe(
          Effect.as("found"),
          Effect.catchTag("FileNotFound", (e) => Effect.succeed(e._tag)),
        );
        yield* target.files.remove(dir);
        const removed = yield* target.files.stat(dir).pipe(
          Effect.as("present"),
          Effect.catchTag("FileNotFound", (e) => Effect.succeed(e._tag)),
        );
        return {
          dir: { isDir: dirInfo.isDir, permissions: dirInfo.permissions },
          text,
          bytes: Array.from(read),
          listed: listed
            .map((f) => ({ name: f.name, isDir: f.isDir, size: f.size }))
            .sort((x, y) => x.name.localeCompare(y.name)),
          info: { name: info.name, size: info.size, isDir: info.isDir, path: info.path },
          missing,
          removed,
        };
      });

    const watch = (dir: string) =>
      Effect.gen(function* () {
        yield* target.files.makeDir(dir);
        const started = yield* Deferred.make<void>();
        const seen = yield* target.files.watch(dir).pipe(
          Stream.tap((e) =>
            e.event === "start" ? Deferred.succeed(started, undefined) : Effect.void,
          ),
          Stream.filter((e): e is FsEvent => e.event === "fs" && e.data.name === "w.txt"),
          Stream.take(1),
          Stream.runCollect,
          Effect.timeout("30 seconds"),
          Effect.forkChild,
        );
        yield* Deferred.await(started).pipe(Effect.timeout("20 seconds"));
        yield* target.files.write(`${dir}/w.txt`, "watched");
        const events = yield* Fiber.join(seen);
        return {
          events: events.map((e) => ({
            name: e.data.name,
            isDir: e.data.isDir,
            type: e.data.type,
          })),
        };
      });

    const fs = (dir: string) =>
      Effect.gen(function* () {
        yield* target.files.makeDir(dir);
        const uploaded = yield* target.fs.uploadFiles({
          files: [
            { path: `${dir}/one.txt`, content: "needle one" },
            { path: `${dir}/nested/two.bin`, content: Uint8Array.of(0, 1, 2, 255) },
          ],
        });
        const downloaded = yield* target.fs.downloadFiles({
          paths: [`${dir}/one.txt`, `${dir}/nested/two.bin`, `${dir}/missing.txt`],
        });
        yield* target.fs.moveFile({ source: `${dir}/one.txt`, destination: `${dir}/moved.txt` });
        const search = yield* target.fs.searchFiles({ path: dir, pattern: "*.txt" });
        const find = yield* target.fs.findInFiles({ path: dir, pattern: "needle" });
        const replace = yield* target.fs.replaceInFiles({
          files: [`${dir}/moved.txt`],
          pattern: "needle",
          newValue: "thread",
        });
        const replaced = yield* target.files.readText(`${dir}/moved.txt`);
        yield* target.fs.setPermissions({ path: `${dir}/moved.txt`, mode: "600" });
        const perms = yield* target.fs.getFileInfo({ path: `${dir}/moved.txt` });
        const tree = yield* target.fs.listFiles({ path: dir, depth: "2" });
        return {
          uploaded: {
            files: uploaded.files
              .map((f) => ({ path: f.path, bytes: f.bytes }))
              .sort((x, y) => x.path.localeCompare(y.path)),
            errors: uploaded.errors,
          },
          downloaded: downloaded
            .map((r) =>
              "data" in r
                ? { path: r.path, bytes: Array.from(r.data) }
                : { path: r.path, code: r.code },
            )
            .sort((x, y) => x.path.localeCompare(y.path)),
          search: [...search.files].sort(),
          find: find.items.map((m) => ({ file: m.file, line: m.line, content: m.content })),
          replace: replace.map((r) => ({ file: r.file, success: r.success })),
          replaced,
          permissions: perms.permissions,
          tree: tree.map((f) => f.path).sort(),
        };
      });

    const git = (dir: string) =>
      Effect.gen(function* () {
        const path = `${dir}/hello`;
        yield* target.files.makeDir(dir);
        yield* target.git.cloneGit({ url: HelloWorldRepo, path });
        const cloned = yield* target.git.getGitStatus({ path });
        const branchesBefore = yield* target.git.listBranches({ path });
        yield* target.git.createBranch({ path, name: "alchemy-fx" });
        yield* target.git.checkoutGit({ path, branch: "alchemy-fx" });
        yield* target.files.write(`${path}/fx.txt`, "fx\n");
        const untracked = yield* target.git.getGitStatus({ path });
        yield* target.git.addGit({ path, files: ["fx.txt"] });
        const staged = yield* target.git.getGitStatus({ path });
        const commit = yield* target.git.commitGit({
          path,
          message: "add fx",
          author: "Alchemy Fx",
          email: "fx@alchemy.run",
        });
        const history = yield* target.git.getGitHistory({ path });
        const clean = yield* target.git.getGitStatus({ path });
        const branchesAfter = yield* target.git.listBranches({ path });
        const remotes = yield* target.git.listRemotes({ path });
        const notRepo = yield* target.git.getGitStatus({ path: dir }).pipe(
          Effect.as("repo"),
          Effect.catchTag("GitRepoNotFound", (e) => Effect.succeed(e._tag)),
        );
        const fileStatus = (s: typeof cloned) =>
          s.fileStatus.map((f) => ({ name: f.name, staging: f.staging, worktree: f.worktree }));
        return {
          cloned: { branch: cloned.currentBranch, files: fileStatus(cloned) },
          branchesBefore: [...branchesBefore.branches].sort(),
          untracked: { branch: untracked.currentBranch, files: fileStatus(untracked) },
          staged: fileStatus(staged),
          commit: commit.hash,
          head: history[0] && {
            hash: history[0].hash,
            message: history[0].message,
            author: history[0].author,
            email: history[0].email,
          },
          historyLength: history.length,
          clean: fileStatus(clean),
          branchesAfter: [...branchesAfter.branches].sort(),
          remotes: remotes.remotes.map((r) => ({ name: r.name, url: r.url })),
          notRepo,
        };
      });

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const { pathname } = new URL(request.url, "http://host");
        const dir = `/tmp/alchemy-fx${pathname.replace("/", "-")}`;
        if (pathname === "/files")
          return yield* HttpServerResponse.json(yield* inDir(dir, files(dir)));
        if (pathname === "/watch")
          return yield* HttpServerResponse.json(yield* inDir(dir, watch(dir)));
        if (pathname === "/fs") return yield* HttpServerResponse.json(yield* inDir(dir, fs(dir)));
        if (pathname === "/git") return yield* HttpServerResponse.json(yield* inDir(dir, git(dir)));
        return HttpServerResponse.text("ok");
      }).pipe(
        Effect.catch((e) => Effect.succeed(HttpServerResponse.text(String(e), { status: 500 }))),
      ),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        DaytonaV2.ConnectSandboxHttp,
        // The host runs this suite's own code, so its key may live in the sandbox.
        Gateway.Unprotected,
      ),
    ),
  ),
) {}
