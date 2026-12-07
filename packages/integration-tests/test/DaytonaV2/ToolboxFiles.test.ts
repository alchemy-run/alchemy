import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import ToolboxFilesHost, { HelloWorldRepo } from "./fixtures/toolbox-files/host.ts";
import { FilesTarget } from "./fixtures/toolbox-files/resources.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: DaytonaV2.providers(),
});

// The host mints its key at deploy, which needs a signed-in profile.
const Stack = Alchemy.Stack(
  "DaytonaV2ToolboxFilesStack",
  { providers: DaytonaV2.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    yield* FilesTarget;
    const host = yield* ToolboxFilesHost;
    return { url: host.url.as<string>() };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 300_000 });

// A fresh preview URL takes a few seconds to serve: retry the index route
// until it answers, then call each behavior route once, so it never replays.
const call = (route: string) =>
  Effect.gen(function* () {
    const { url } = yield* stack;
    const client = yield* HttpClient.HttpClient;
    yield* HttpClient.filterStatusOk(client)
      .get(url)
      .pipe(Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 15 }));
    const response = yield* client.get(`${url}${route}`);
    const body = yield* response.text;
    if (response.status !== 200) {
      return yield* Effect.die(new Error(`${route} answered ${response.status}: ${body}`));
    }
    return JSON.parse(body) as Record<string, unknown>;
  });

describe("DaytonaV2 sandbox files and git", { tags: ["provider:daytona-v2", "live"] }, () => {
  test(
    "files: write, read, list, stat, makeDir, remove, and a typed missing-file error",
    Effect.gen(function* () {
      const dir = "/tmp/alchemy-fx-files";
      expect(yield* call("/files")).toEqual({
        dir: { isDir: true, permissions: "0750" },
        text: "hello files",
        bytes: Array.from({ length: 256 }, (_, i) => i),
        listed: [
          { name: "a.txt", isDir: false, size: 11 },
          { name: "b.bin", isDir: false, size: 256 },
        ],
        info: { name: "a.txt", size: 11, isDir: false, path: `${dir}/a.txt` },
        missing: "FileNotFound",
        removed: "FileNotFound",
      });
    }),
    { timeout: 120_000 },
  );

  test(
    "files.watch streams a change in the watched directory",
    Effect.gen(function* () {
      const { events } = (yield* call("/watch")) as {
        events: Array<{ name: string; isDir: boolean; type: string }>;
      };
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ name: "w.txt", isDir: false });
      expect(["create", "write"]).toContain(events[0]!.type);
    }),
    { timeout: 120_000 },
  );

  test(
    "fs: bulk upload and download, move, search, find, replace, permissions, deep list",
    Effect.gen(function* () {
      const dir = "/tmp/alchemy-fx-fs";
      expect(yield* call("/fs")).toEqual({
        uploaded: {
          files: [
            { path: `${dir}/nested/two.bin`, bytes: 4 },
            { path: `${dir}/one.txt`, bytes: 10 },
          ],
          errors: [],
        },
        downloaded: [
          { path: `${dir}/missing.txt`, code: "FILE_NOT_FOUND" },
          { path: `${dir}/nested/two.bin`, bytes: [0, 1, 2, 255] },
          { path: `${dir}/one.txt`, bytes: Array.from(new TextEncoder().encode("needle one")) },
        ],
        search: [`${dir}/moved.txt`],
        find: [{ file: `${dir}/moved.txt`, line: 1, content: "needle one" }],
        replace: [{ file: `${dir}/moved.txt`, success: true }],
        replaced: "thread one",
        permissions: "0600",
        tree: [`${dir}/moved.txt`, `${dir}/nested`, `${dir}/nested/two.bin`],
      });
    }),
    { timeout: 120_000 },
  );

  test(
    "git: clone, status, branches, create and check out a branch, add, commit, log",
    Effect.gen(function* () {
      const result = (yield* call("/git")) as {
        commit: string;
        head: { hash: string };
        historyLength: number;
      };
      expect(result).toMatchObject({
        cloned: { branch: "master", files: [] },
        branchesBefore: ["master"],
        untracked: { branch: "alchemy-fx", files: [{ name: "fx.txt" }] },
        staged: [{ name: "fx.txt" }],
        head: { message: "add fx", author: "Alchemy Fx", email: "fx@alchemy.run" },
        clean: [],
        branchesAfter: ["alchemy-fx", "master"],
        remotes: [{ name: "origin", url: HelloWorldRepo }],
        notRepo: "GitRepoNotFound",
      });
      expect(result.commit).toMatch(/^[0-9a-f]{40}$/);
      expect(result.head.hash).toBe(result.commit);
      // The log holds the clone's history under the new commit.
      expect(result.historyLength).toBeGreaterThan(1);
    }),
    { timeout: 120_000 },
  );
});
