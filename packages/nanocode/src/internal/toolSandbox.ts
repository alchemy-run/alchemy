import {
  SandboxError,
  sandboxErrorMessage,
  Sandboxes,
  type SandboxHandle,
  type ExecOptions,
} from "@alchemy.run/ai/Sandbox";
import * as Context from "effect/Context";
import { SecureRandom } from "effect/crypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { App } from "nanocode-ts/cloudflare";
import type { Call, Service } from "nanocode-ts/cloudflare/sandbox";
import { sessionObject } from "./sessionState.ts";

class CurrentWorkspace extends Context.Service<
  CurrentWorkspace,
  { key: string; handle: Effect.Effect<SandboxHandle, string> }
>()("Nanocode.CurrentWorkspace") {}

const unavailable = (operation: string) =>
  Effect.fail(
    new SandboxError({
      operation,
      code: "unavailable",
      message: "Nanocode owns the lifetime of the active session workspace",
    }),
  );

export const sessionSandboxes = Layer.succeed(Sandboxes, {
  open: Effect.fn(function* (key) {
    const current = yield* Effect.serviceOption(CurrentWorkspace);
    if (current._tag === "None" || current.value.key !== key) return yield* unavailable("open");
    return yield* current.value.handle;
  }),
  suspend: () => unavailable("suspend"),
  remove: () => unavailable("remove"),
});

// sandboxOf and sessionSandbox attach the operation and path to typed failures.
export const workspaceRequest = <A>(run: (signal: AbortSignal) => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: sandboxErrorMessage,
  });

export function workspaceForTool(
  env: Record<string, unknown>,
  binding: string | undefined,
  authority: App.SessionAuthority,
) {
  const { account_id: account, session_name: name, session_id: key } = authority;
  const sandbox = binding && (env[binding + "_SANDBOX"] as Service | undefined);
  if (!binding || !name || !sandbox) return;
  const namespace = env[binding] as App.Env["SESSIONS"];
  const object = namespace.idFromName(JSON.stringify([account, name])).toString();
  const cwd = (env[binding + "_CWD"] as string | undefined) ?? "/workspace";
  const stub = sessionObject(namespace, account, name);
  return Effect.gen(function* () {
    const epoch = yield* workspaceRequest(() => stub.alchemyWorkspace(key));
    const call: Call = { object, account, scope: "owner", epoch, cwd };
    const handle: SandboxHandle = {
      files: {
        read: (path) => workspaceRequest(() => sandbox.readBytes(call, path)),
        write: (path, data) =>
          workspaceRequest(() =>
            typeof data === "string"
              ? sandbox.write(call, path, data)
              : sandbox.writeBytes(call, path, data),
          ),
      },
      exec: (command, options?: ExecOptions) =>
        workspaceRequest(async (signal) => {
          const runId = SecureRandom.uuidV4Unsafe();
          const cancel = () => {
            void sandbox.cancel?.(runId).catch(() => undefined);
          };
          signal.addEventListener("abort", cancel, { once: true });
          try {
            const quote = (arg: string) => "'" + arg.replaceAll("'", "'\\''") + "'";
            const variables = Object.entries(options?.env ?? {}).map(([name, value]) => {
              if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
                throw new SandboxError({
                  operation: "exec",
                  code: "invalid",
                  message: "Invalid environment variable",
                });
              return "export " + name + "=" + quote(value) + "\n";
            });
            const line = typeof command === "string" ? command : command.map(quote).join(" ");
            const result = await sandbox.run(
              { ...call, runId },
              {
                command: variables.join("") + line,
                cwd: options?.cwd ?? cwd,
                timeout_ms: options?.timeout ?? null,
              },
            );
            return { exitCode: result.exit_code, stdout: result.stdout, stderr: result.stderr };
          } finally {
            signal.removeEventListener("abort", cancel);
          }
        }),
      start: () => unavailable("start"),
    };
    return handle;
  });
}
export { CurrentWorkspace };
