import * as Cloudflare from "@alchemy.run/cloudflare";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schedule from "effect/Schedule";
import * as pathe from "pathe";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
  dev: true,
});

const secret = "host-secret-7f3a";

const Stack = Alchemy.Stack(
  "NanocodeWorkspaceLocal",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const files = yield* Cloudflare.R2.Bucket("WorkspaceFiles");
    const runner = yield* Cloudflare.Worker("WorkspaceRunner", {
      main: pathe.resolve(import.meta.dirname, "fixtures/WorkspaceRunner.ts"),
      env: { FILES: files },
    });
    const sandbox = yield* Cloudflare.Worker("WorkspaceSandbox", {
      main: import.meta.resolve("@alchemy.run/nanocode/Cloudflare/WorkspaceSandbox"),
      env: {
        FILES: files,
        RUNNER: runner,
        SHELL: JSON.stringify({ maxFileBytes: 4096, pdf: true }),
      },
    });
    const shell = yield* Cloudflare.Worker("WorkspaceShell", {
      main: pathe.resolve(import.meta.dirname, "fixtures/WorkspaceShell.ts"),
      env: {
        FILES: files,
        RUNNER: runner,
        SANDBOX: Cloudflare.WorkerEntrypoint(sandbox, "SandboxRunner"),
        SESSIONS: Cloudflare.DurableObject("Session"),
        SECRET: secret,
      },
    });
    return { url: shell.url.as<string>() };
  }),
);

const post = (url: string, body: object) =>
  HttpClient.execute(HttpClientRequest.post(url).pipe(HttpClientRequest.bodyJsonUnsafe(body))).pipe(
    Effect.flatMap((response) =>
      Effect.map(response.json, (json) => ({ status: response.status, json: json as any })),
    ),
  );

const stack = beforeAll(
  Effect.tap(Effect.andThen(destroy(Stack), deploy(Stack)), ({ url }) =>
    post(url, { op: "prefix", account: "warm", scope: [] }).pipe(
      Effect.repeat({
        until: ({ status }) => status === 200,
        schedule: Schedule.spaced("1 second"),
        times: 20,
      }),
    ),
  ),
  { timeout: 180_000 },
);
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack));

const op = (body: object) =>
  Effect.flatMap(stack, ({ url }) => post(url, body)).pipe(
    Effect.map(({ status, json }) => {
      expect({ status, json }).toMatchObject({ status: 200 });
      return json;
    }),
  );

interface Result {
  exitCode: number;
  stdout: string;
  stderr: string;
}
const exec = (session: string, script: string, more: object = {}) =>
  op({ op: "exec", session, script, ...more }) as Effect.Effect<Result>;
const keys = (session: string) =>
  op({ op: "keys", prefix: session + "/" }) as Effect.Effect<string[]>;

describe(
  "Nanocode R2 workspace",
  { tags: ["local", "provider:nanocode", "provider:cloudflare"] },
  () => {
    test(
      "shell commands and the runner share the session's prefix",
      Effect.gen(function* () {
        const session: string = yield* op({ op: "prefix", account: "acct", scope: ["shared"] });
        expect(session).toMatch(/^nc-[0-9a-f]{40}$/);

        const read = yield* exec(
          session,
          "mkdir -p src && echo hello > src/a.txt && python3 read src/a.txt",
        );
        expect(read).toMatchObject({ exitCode: 0, stdout: "hello\n" });

        const written = yield* exec(
          session,
          "python3 write out/b.txt from-runner && cat out/b.txt && ls",
        );
        expect(written).toMatchObject({ exitCode: 0, stdout: "from-runnerout\nsrc\n" });
        expect((yield* keys(session)).sort()).toEqual([
          session + "/out/b.txt",
          session + "/src/",
          session + "/src/a.txt",
        ]);
      }),
    );

    test(
      "the runner gets the command's arguments, directory, exports and input, never the host's bindings",
      Effect.gen(function* () {
        const session = "contract";
        const piped = yield* exec(
          session,
          'mkdir -p src && cd src && export SHOWN=yes && echo piped | python3 request one "two words"',
        );
        expect(piped.exitCode).toBe(0);
        expect(piped.stdout).not.toContain(secret);
        expect(JSON.parse(piped.stdout)).toMatchObject({
          session,
          args: ["request", "one", "two words"],
          cwd: "/workspace/src",
          env: { SHOWN: "yes" },
          stdin: "piped\n",
          timeoutMs: 90_000,
          network: false,
        });

        const plain = JSON.parse(
          (yield* exec(session, "python request", { options: { network: true } })).stdout,
        );
        expect(plain).toMatchObject({ cwd: "/workspace", network: true });
        expect(plain).not.toHaveProperty("stdin");
      }),
    );

    test(
      "exit codes, runner failures and malformed replies reach the shell",
      Effect.gen(function* () {
        expect(yield* exec("failures", "python3 exit 3")).toMatchObject({
          exitCode: 3,
          stdout: "partial",
          stderr: "boom",
        });
        const crashed = yield* exec("failures", "python3 crash");
        expect(crashed.exitCode).toBe(1);
        expect(crashed.stderr).toContain("runner failed (500): sandbox failed to start");
        const garbage = yield* exec("failures", "python3 garbage");
        expect(garbage.exitCode).toBe(1);
        expect(garbage.stderr).toContain("not a RunnerResult");
        const flood = yield* exec("failures", "python3 flood 100000", {
          options: { limits: { maxBufferLength: 50_000 } },
        });
        expect(flood.exitCode).toBe(1);
        expect(flood.stderr).toContain("exceeded the shell's buffer");
      }),
    );

    test(
      "sessions are isolated and paths cannot leave the prefix",
      Effect.gen(function* () {
        expect(yield* exec("iso-a", "echo a > f.txt && cat ../workspace/f.txt")).toMatchObject({
          exitCode: 0,
          stdout: "a\n",
        });
        const other = yield* exec(
          "iso-a-b",
          "cat f.txt; cat ../f.txt; cat /workspace/../f.txt; ls",
        );
        expect(other.stdout).toBe("");
        expect(other.stderr.match(/f\.txt/g)).toHaveLength(3);
        expect(yield* keys("iso-a-b")).toEqual([]);
        expect(yield* keys("iso-a")).toEqual(["iso-a/f.txt"]);

        const { status, json } = yield* Effect.flatMap(stack, ({ url }) =>
          post(url, { op: "exec", session: "Bad/Session", script: "ls" }),
        );
        expect(status).toBe(500);
        expect(json.error).toContain("RangeError");
      }),
    );

    test(
      "files past maxFileBytes stay out of the isolate and still reach the runner",
      Effect.gen(function* () {
        const session = "limits";
        yield* op({ op: "put", key: session + "/big.txt", text: "x".repeat(2000) });
        const options = { options: { maxFileBytes: 1200 } };
        const cat = yield* exec(session, "cat big.txt", options);
        expect(cat.exitCode).not.toBe(0);
        expect(cat.stdout).toBe("");
        expect((yield* exec(session, "python3 read big.txt", options)).stdout).toHaveLength(2000);
        const write = yield* exec(session, "printf '%1500s' x > copy.txt", options);
        expect(write.exitCode).not.toBe(0);
        expect(write.stderr).toMatch(/file too large/i);
      }),
    );

    test(
      "curl reaches no network unless it is enabled",
      Effect.gen(function* () {
        const curl = yield* exec("network", "curl -s https://example.com/");
        expect(curl.stdout + curl.stderr).toContain("Workspace network access is disabled");
      }),
    );

    test(
      "appends, directory moves and recursive removal keep the bucket in step",
      Effect.gen(function* () {
        const session = "tree";
        const moved = yield* exec(
          session,
          [
            "mkdir -p d/e && echo 1 > d/e/x && mkdir d/empty",
            "echo one >> log && echo two >> log",
            "mv d moved && ls moved moved/e && cat moved/e/x log",
            "test ! -e d && echo gone",
          ].join(" && "),
        );
        expect(moved).toMatchObject({
          exitCode: 0,
          stdout: "moved:\ne\nempty\n\nmoved/e:\nx\n1\none\ntwo\ngone\n",
        });
        expect((yield* keys(session)).sort()).toEqual([
          session + "/log",
          session + "/moved/",
          session + "/moved/e/",
          session + "/moved/e/x",
          session + "/moved/empty/",
        ]);
        expect(yield* exec(session, "rm -r moved log && ls")).toMatchObject({
          exitCode: 0,
          stdout: "",
        });
        expect(yield* keys(session)).toEqual([]);
      }),
    );

    test(
      "the split sandbox finds a session's uploads by account, object and scope",
      Effect.gen(function* () {
        const object: string = yield* op({ op: "object", account: "acct", name: "review" });
        const call = { account: "acct", object, scope: "owner", epoch: 1 };
        const prefix: string = yield* op({
          op: "upload",
          account: "acct",
          name: "review",
          path: "/workspace/uploads/brief.txt",
          text: "brief",
        });
        expect(prefix).toBe(yield* op({ op: "prefix", account: "acct", scope: [object, "owner"] }));
        const sandbox = (method: string, ...args: unknown[]) =>
          op({ op: "sandbox", method, call, args });

        expect(yield* sandbox("read", "/workspace/uploads/brief.txt")).toBe("brief");
        expect(
          yield* sandbox("run", { command: "python3 write copy.txt < uploads/brief.txt && ls" }),
        ).toMatchObject({ exit_code: 0, stdout: "copy.txt\nuploads\n" });
        yield* sandbox("write", "notes.md", "n");
        expect((yield* keys(prefix)).sort()).toEqual([
          prefix + "/copy.txt",
          prefix + "/notes.md",
          prefix + "/uploads/brief.txt",
        ]);
        expect(
          yield* op({
            op: "sandbox",
            method: "read",
            call: { ...call, scope: "child" },
            args: ["/workspace/uploads/brief.txt"],
          }),
        ).toBe(null);
      }),
    );

    test(
      "paged Read passes only a scoped path and optional range to the runner",
      Effect.gen(function* () {
        const call = {
          account: "acct",
          object: "session",
          scope: "child",
          epoch: 1,
          env: { secret },
        };
        const session = yield* op({ op: "prefix", account: "acct", scope: ["session", "child"] });
        const path = "/workspace/uploads/plan.pdf";
        const range = { first: 11, last: 12 };
        const read = { op: "sandbox", method: "readPdf", call };
        expect(yield* op({ ...read, args: [path] })).toEqual({ session, path });
        expect(yield* op({ ...read, args: [path, range] })).toEqual({ session, path, range });
        const { url } = yield* stack;
        const outside = yield* post(url, { ...read, args: ["/workspace/../plan.pdf"] });
        expect(outside.json.error).toContain("not inside /workspace");
      }),
    );

    test(
      "deleting a workspace removes its files and leaves others",
      Effect.gen(function* () {
        yield* exec("gone", "mkdir a && echo x > a/b && echo y > c");
        yield* exec("kept", "echo z > c");
        yield* op({ op: "delete", session: "gone" });
        yield* op({ op: "delete", session: "gone" });
        expect(yield* keys("gone")).toEqual([]);
        expect(yield* keys("kept")).toEqual(["kept/c"]);
      }),
    );
  },
);
