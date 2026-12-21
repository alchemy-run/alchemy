import type { Files, SandboxExec } from "alchemy/Sandbox";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as Response from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import { PdfRange, poppler } from "../internal/poppler.ts";

const Session = Schema.String.check(Schema.isPattern(/^[a-z0-9-]{1,64}$/));
const pdf = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      session: Session,
      path: Schema.String,
      range: Schema.optional(PdfRange),
    }),
  ),
);

const command = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      session: Session,
      network: Schema.Boolean,
      args: Schema.Array(Schema.String),
      cwd: Schema.String,
      env: Schema.optional(Schema.Record(Schema.String, Schema.String)),
      stdin: Schema.optional(Schema.String),
      timeoutMs: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))),
    }),
  ),
);

type PythonSandbox<E> = SandboxExec<E> & {
  readonly files: Pick<Files<E>, "write"> & Partial<Pick<Files<E>, "read">>;
};

/**
 * Serve the R2 workspace's python and python3 commands on a private Worker.
 * Acquire a fresh sandbox with the given session prefix mounted at /workspace.
 * Register cleanup with Effect.acquireRelease. The scope closes on failure too.
 * Bind only to a trusted sandbox Worker. Code in the sandbox controls its own
 * arguments and environment and must not inherit application credentials.
 */
export const PythonCommand = <E, R, CommandError>(
  open: (
    session: string,
    network: boolean,
  ) => Effect.Effect<PythonSandbox<CommandError>, E, R | Scope.Scope>,
) =>
  Effect.gen(function* () {
    const req = yield* HttpServerRequest;
    if (req.url === "/pdf") {
      const input = pdf(yield* req.text);
      if (Option.isNone(input)) return Response.text("Invalid PDF request", { status: 400 });
      const { session, path, range } = input.value;
      return yield* poppler(yield* open(session, false), path, range);
    }
    const input = command(yield* req.text);
    if (Option.isNone(input)) return Response.text("Invalid Python command", { status: 400 });
    const { session, args, cwd, stdin, env, timeoutMs } = input.value;
    const box = yield* open(session, input.value.network);
    // Daytona v2 exec has no stdin option. Keep the script out of argv and R2.
    if (stdin !== undefined) yield* box.files.write("/tmp/nanocode-stdin", stdin);
    const { exitCode, stdout, stderr } = yield* box.exec(
      stdin !== undefined
        ? ["sh", "-c", 'exec python3 "$@" </tmp/nanocode-stdin', "python3", ...args]
        : ["python3", ...args],
      { cwd, env, timeout: timeoutMs },
    );
    return yield* Response.json({ exitCode, stdout, stderr });
  }).pipe(
    Effect.scoped,
    Effect.catchCause(() =>
      Effect.succeed(Response.text("Python sandbox failed", { status: 502 })),
    ),
  );
