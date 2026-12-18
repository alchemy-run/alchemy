import {
  SandboxError,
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
  { key: string; handle: SandboxHandle }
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
  open: (key) =>
    Effect.flatMap(Effect.serviceOption(CurrentWorkspace), (current) =>
      current._tag === "Some" && current.value.key === key
        ? Effect.succeed(current.value.handle)
        : unavailable("open"),
    ),
  suspend: () => unavailable("suspend"),
  remove: () => unavailable("remove"),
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
    const epoch = yield* Effect.promise(() => stub.alchemyWorkspace(key));
    const call: Call = { object, account, scope: "owner", epoch, cwd };
    const handle: SandboxHandle = {
      files: {
        read: (path) => Effect.promise(() => sandbox.readBytes(call, path)),
        write: (path, data) =>
          Effect.promise(() =>
            typeof data === "string"
              ? sandbox.write(call, path, data)
              : sandbox.writeBytes(call, path, data),
          ),
      },
      exec: (command, options?: ExecOptions) =>
        Effect.promise(async (signal) => {
          const runId = SecureRandom.uuidV4Unsafe();
          const cancel = () => {
            void sandbox.cancel?.(runId).catch(() => undefined);
          };
          signal.addEventListener("abort", cancel, { once: true });
          try {
            const quote = (arg: string) => "'" + arg.replaceAll("'", "'\\''") + "'";
            const variables = Object.entries(options?.env ?? {}).map(([name, value]) => {
              if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
                throw new Error("Invalid environment variable");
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
    return { key, handle };
  });
}
export { CurrentWorkspace };
