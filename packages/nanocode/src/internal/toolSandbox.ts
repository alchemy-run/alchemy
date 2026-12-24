import {
  SandboxError,
  Sandboxes,
  type SandboxHandle,
  type ExecOptions,
} from "@alchemy.run/ai/Sandbox";
import { waitUntil } from "@alchemy.run/cloudflare/Workers/WorkerRuntime";
import { messageOf } from "alchemy/Util/error";
import { shellQuote } from "alchemy/Util/shell";
import * as Context from "effect/Context";
import { SecureRandom } from "effect/crypto";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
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
    catch: messageOf,
  });

/**
 * External sandboxes for one session's tool call. A delete can remove the
 * sandbox while this call still opens it, so check again afterwards and remove
 * what was opened too late.
 */
export const externalSandboxes = (
  sandboxes: Sandboxes["Service"],
  session: () => ReturnType<typeof sessionObject>,
  id: string,
): Sandboxes["Service"] => ({
  ...sandboxes,
  open: Effect.fn(function* (key) {
    yield* workspaceRequest(() => session().alchemyWorkspace(id));
    const opened = yield* Deferred.make<SandboxHandle, string>();
    // Deleting the session can drop this request, and the check must still run.
    yield* Effect.gen(function* () {
      // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- AI.Sandboxes leaves provider errors unknown. sessionSandbox reports their message.
      const exit = yield* sandboxes.open(key).pipe(Effect.mapError(messageOf), Effect.exit);
      const deleted = yield* workspaceRequest(() => session().alchemyDeleted(id)).pipe(
        Effect.retry({ schedule: Schedule.exponential("200 millis"), times: 5 }),
      );
      if (!deleted) return yield* exit;
      // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- as above
      yield* Effect.mapError(sandboxes.remove(key), messageOf);
      return yield* Effect.fail("Nanocode session was deleted");
    }).pipe(Deferred.into(opened), waitUntil);
    return yield* Deferred.await(opened);
  }),
});

export function workspaceForTool(
  env: Record<string, unknown>,
  binding: string | undefined,
  authority: App.SessionAuthority,
) {
  const { account_id: account, session_name: name, session_id: key } = authority;
  const sandbox = binding && (env[binding + "SANDBOX"] as Service | undefined);
  if (!binding || !name || !sandbox) return;
  const namespace = env[binding] as App.Env["SESSIONS"];
  const cwd = (env[binding + "CWD"] as string | undefined) ?? "/workspace";
  const stub = sessionObject(namespace, account, name);
  return Effect.gen(function* () {
    const epoch = yield* workspaceRequest(() => stub.alchemyWorkspace(key));
    const call: Call = { object: stub.id.toString(), account, scope: "owner", epoch, cwd };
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
            const variables = Object.entries(options?.env ?? {}).map(([name, value]) => {
              if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
                throw new SandboxError({
                  operation: "exec",
                  code: "invalid",
                  message: "Invalid environment variable",
                });
              return "export " + name + "=" + shellQuote(value) + "\n";
            });
            const line = typeof command === "string" ? command : command.map(shellQuote).join(" ");
            const result = await sandbox.run(
              { ...call, runId },
              {
                command: variables.join("") + line,
                cwd: options?.cwd ?? cwd,
                timeout_ms: options?.timeout ?? null,
              },
            );
            return {
              exitCode: result.exit_code,
              stdout: result.stdout,
              stderr: result.stderr,
              truncated: result.truncated,
            };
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
