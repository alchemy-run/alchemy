import { sha256 } from "alchemy/Util/sha256";
import * as Effect from "effect/Effect";
import { Bash, FileSystem, MemoryFileSystem, Mount, type Command } from "nanocode-ts/bash";
import { denyNetwork } from "../internal/denyNetwork.ts";

/** Where the bucket's session prefix is mounted, in the shell and in the runner. */
export const root = "/workspace";

const sessionPattern = /^[a-z0-9-]{1,64}$/;
const defaultFileBytes = 32 * 1024 * 1024;

/**
 * What the shell posts to the runner's `fetch` for `python` and `python3`. The
 * runner mounts the bucket's `${session}/` prefix at `/workspace`, runs
 * `python3 ...args` there and answers with a {@link RunnerResult}.
 */
export interface RunnerRequest {
  /** The session's prefix: lowercase letters, digits and `-`. */
  session: string;
  /** Arguments after the program name. */
  args: string[];
  cwd: string;
  /** The shell's exported variables, never the host's. */
  env: Record<string, string>;
  /** Present only when the command read nonempty standard input. */
  stdin?: string;
  /** Milliseconds the command may run. */
  timeoutMs: number;
  /** Whether the command may reach the internet. */
  network: boolean;
}

/** The runner's JSON reply. A non-2xx status reports a runner failure as text. */
export interface RunnerResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface ShellOptions extends Pick<Bash.create.Options, "cwd" | "env" | "limits" | "wasm"> {
  /**
   * Let `curl` and the runner's commands reach the internet.
   * @default false
   */
  network?: boolean;
  /**
   * Largest file the shell reads or writes in the bucket. Larger files stay
   * readable by the runner's commands.
   * @default 33554432 (32 MiB)
   */
  maxFileBytes?: number;
}

/**
 * The bucket prefix of one workspace: `nc-` and 40 hex digits of the SHA-256
 * of the account and the scope that names the workspace. Pass the same
 * values everywhere a workspace is opened or filled. An Agent's split runner
 * names a session's workspace by its account, its Durable Object id and the
 * SDK scope, `"owner"` for the session itself.
 */
export const workspacePrefix = (account: string, ...scope: string[]): Promise<string> =>
  Effect.runPromise(sha256(JSON.stringify([account, ...scope]))).then(
    (digest) => "nc-" + digest.slice(0, 40),
  );

/**
 * The workspace prefix of an Agent session, for uploading files before or
 * between turns. `sessions` is the Agent's `AgentSession` namespace.
 */
export const sessionWorkspacePrefix = (
  sessions: DurableObjectNamespace,
  account: string,
  name: string,
) =>
  workspacePrefix(
    account,
    sessions.idFromName(JSON.stringify([account, name])).toString(),
    "owner",
  );

/**
 * The bucket key of a workspace path, such as `/workspace/uploads/report.pdf`.
 *
 * **Example:** Upload a file a session will find in `/workspace/uploads`
 * ```ts
 * const prefix = await sessionWorkspacePrefix(env.SESSIONS, account, "review-1");
 * await env.FILES.put(workspaceKey(prefix, "/workspace/uploads/report.pdf"), pdf);
 * ```
 */
export const workspaceKey = (session: string, path: string) => {
  checkSession(session);
  const target = FileSystem.normalize(path);
  if (!target.startsWith(root + "/")) throw new RangeError(path + " is not inside " + root);
  return session + target.slice(root.length);
};

/** Delete every file of a workspace. Deleting an empty workspace does nothing. */
export async function deleteWorkspace(bucket: R2Bucket, session: string) {
  checkSession(session);
  for (;;) {
    const { objects } = await bucket.list({ prefix: session + "/" });
    if (!objects.length) return;
    await bucket.delete(objects.map(({ key }) => key));
  }
}

function checkSession(session: string) {
  if (!sessionPattern.test(session))
    throw new RangeError("A workspace session is 1-64 lowercase letters, digits and -");
}

/**
 * A Nanocode Bash whose `/workspace` is the bucket's `${session}/` prefix.
 * `python` and `python3` run through `runner`, which sees the same files;
 * every other command runs in WebAssembly. Paths outside `/workspace` last
 * for this shell only.
 *
 * **Example:** A shell for one session in a Durable Object
 * ```ts
 * const prefix = await workspacePrefix(account, sessionName);
 * const shell = await makeShell(env.FILES, prefix, env.RUNNER);
 * const { stdout } = await shell.exec("python3 -c 'print(6 * 7)'");
 * ```
 */
export async function makeShell(
  bucket: R2Bucket,
  session: string,
  runner: Fetcher,
  { network = false, maxFileBytes = defaultFileBytes, ...options }: ShellOptions = {},
): Promise<Bash.Bash> {
  checkSession(session);
  const python: Command.Handler = async (ctx) => {
    const stdin = ctx.stdin.attached ? await ctx.stdin.text() : "";
    const request: RunnerRequest = {
      session,
      args: ctx.args,
      cwd: ctx.cwd,
      env: ctx.env,
      ...(stdin ? { stdin } : {}),
      timeoutMs: ctx.limits.timeoutMs,
      network,
    };
    const response = await runner.fetch("https://runner/run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
      signal: ctx.signal,
    });
    const body = await bounded(response, ctx.limits.maxBufferLength);
    if (body === undefined) {
      ctx.stderr.write(ctx.name + ": the runner's reply exceeded the shell's buffer\n");
      return 1;
    }
    if (!response.ok) {
      ctx.stderr.write(ctx.name + ": runner failed (" + response.status + "): " + body + "\n");
      return 1;
    }
    const result = parseResult(body);
    if (!result) {
      ctx.stderr.write(ctx.name + ": the runner's reply is not a RunnerResult\n");
      return 1;
    }
    ctx.stdout.write(result.stdout);
    ctx.stderr.write(result.stderr);
    return result.exitCode;
  };
  return Bash.create({
    ...options,
    cwd: options.cwd ?? root,
    limits: { maxMemoryBytes: 64 * 1024 * 1024, timeoutMs: 90_000, ...options.limits },
    fs: Mount.create(MemoryFileSystem.create({ maxFileBytes }), {
      mounts: { [root]: bucketFileSystem(bucket, session + "/", maxFileBytes) },
    }),
    psh: async () => (await import("nanocode-ts/psh.wasm")).default,
    fetch: network ? fetch : denyNetwork(),
    commands: { python, python3: python },
  });
}

async function bounded(response: Response, maxBytes: number) {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let body = "";
  let size = 0;
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    size += chunk.value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return undefined;
    }
    body += decoder.decode(chunk.value, { stream: true });
  }
  return body + decoder.decode();
}

function parseResult(body: string): RunnerResult | undefined {
  try {
    const { stdout, stderr, exitCode } = JSON.parse(body);
    if (typeof stdout === "string" && typeof stderr === "string" && Number.isInteger(exitCode))
      return { stdout, stderr, exitCode };
  } catch {}
}

/** The bucket's keys under `prefix` as a file system. A key ending in `/` marks an empty directory. */
function bucketFileSystem(bucket: R2Bucket, prefix: string, maxFileBytes: number) {
  const fail = (code: string, path: string): never => {
    throw new FileSystem.FsError(code, path);
  };
  const fileKey = (path: string) => prefix + FileSystem.normalize(path).slice(1);
  const dirKey = (path: string) =>
    FileSystem.normalize(path) === "/" ? prefix : fileKey(path) + "/";
  const keys = async function* (from: string) {
    let cursor: string | undefined;
    do {
      const page = await bucket.list({ prefix: from, cursor });
      for (const object of page.objects) yield object.key;
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  };
  const stat = async (path: string): Promise<FileSystem.FileStat | null> => {
    if (FileSystem.normalize(path) === "/")
      return { kind: "directory", size: 0, mtime: 0, mode: 0o755 };
    const object = await bucket.head(fileKey(path));
    if (object)
      return { kind: "file", size: object.size, mtime: object.uploaded.getTime(), mode: 0o644 };
    const inside = await bucket.list({ prefix: dirKey(path), limit: 1 });
    return inside.objects.length ? { kind: "directory", size: 0, mtime: 0, mode: 0o755 } : null;
  };
  const list = async (path: string) => {
    const from = dirKey(path);
    const names = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await bucket.list({ prefix: from, delimiter: "/", cursor });
      for (const object of page.objects)
        if (object.key !== from) names.add(object.key.slice(from.length));
      for (const dir of page.delimitedPrefixes) names.add(dir.slice(from.length, -1));
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    if (!names.size) {
      const found = await stat(path);
      if (!found) fail("ENOENT", path);
      if (found?.kind === "file") fail("ENOTDIR", path);
    }
    return [...names].sort();
  };
  const tooLarge = (size: number, path: string) => {
    if (size > maxFileBytes) fail("EFBIG", path);
  };
  return {
    stat,
    list,
    async read(path) {
      const object = await bucket.get(fileKey(path));
      if (!object) return fail((await stat(path)) ? "EISDIR" : "ENOENT", path);
      if (object.size > maxFileBytes) {
        await object.body.cancel();
        return fail("EFBIG", path);
      }
      return new Uint8Array(await object.arrayBuffer());
    },
    async write(path, data, append) {
      const old = append ? await bucket.get(fileKey(path)) : null;
      tooLarge((old?.size ?? 0) + data.byteLength, path);
      await bucket.put(
        fileKey(path),
        old ? await new Blob([await old.arrayBuffer(), data.slice()]).arrayBuffer() : data,
      );
    },
    async mkdir(path) {
      if (!(await stat(path))) await bucket.put(dirKey(path), "");
    },
    async remove(path) {
      const found = await stat(path);
      if (!found) return fail("ENOENT", path);
      if (found.kind === "file") return bucket.delete(fileKey(path));
      if ((await list(path)).length) return fail("ENOTEMPTY", path);
      await bucket.delete(dirKey(path));
    },
    async rename(from, to) {
      if (FileSystem.normalize(from) === FileSystem.normalize(to)) return;
      const found = await stat(from);
      if (!found) return fail("ENOENT", from);
      const moves: [string, string][] = [];
      if (found.kind === "file") moves.push([fileKey(from), fileKey(to)]);
      else
        for await (const key of keys(dirKey(from)))
          moves.push([key, dirKey(to) + key.slice(dirKey(from).length)]);
      for (const [source, target] of moves) {
        const object = await bucket.get(source);
        if (object) await bucket.put(target, object.body);
      }
      // One delete call takes at most 1000 keys.
      for (let i = 0; i < moves.length; i += 1000)
        await bucket.delete(moves.slice(i, i + 1000).map(([source]) => source));
    },
  } satisfies FileSystem.FileSystem;
}
