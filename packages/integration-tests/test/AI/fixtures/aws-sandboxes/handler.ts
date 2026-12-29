import * as AI from "@alchemy.run/ai";
import * as AIAWS from "@alchemy.run/ai/AWS";
import { sandboxOf } from "@alchemy.run/ai/Sandbox";
import * as Bedrock from "@alchemy.run/aws/Bedrock";
import * as Lambda from "@alchemy.run/aws/Lambda";
import * as S3 from "@alchemy.run/aws/S3";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import path from "pathe";
import { workspaceRoutes } from "../../workspaces/app.ts";

const main = path.resolve(import.meta.dirname, "handler.ts");

const Base = Bedrock.ToolRunner("SandboxBase", {});

// Each sandbox works on session storage, mounted on the runtime it is a
// session of, so its files outlive a container.
const SandboxesLive = AIAWS.AgentCoreSandboxes(Base).pipe(
  Layer.provide(AIAWS.AgentCoreWorkspaces({ path: "/mnt/workspace" })),
);

export class AwsSandboxesFunction extends Lambda.Function<Lambda.Function>()(
  "AwsSandboxesFunction",
) {}

export default AwsSandboxesFunction.make(
  { main, functionUrl: true, timeout: Duration.minutes(2) },
  Effect.gen(function* () {
    const sandboxes = yield* AI.Sandboxes;

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.originalUrl);
        if (url.pathname === "/ping") return yield* HttpServerResponse.json({ ok: true });
        const workspace = workspaceRoutes(sandboxes, url);
        if (workspace !== undefined) return yield* workspace;
        const key = url.searchParams.get("key")!;

        if (url.pathname === "/files") {
          const sandbox = sandboxOf(yield* sandboxes.open(key));
          yield* sandbox.writeFile("notes/hello.txt", "héllo\nwörld\n");
          const ran = yield* sandbox.exec(["wc", "-l", "notes/hello.txt"], {
            env: { GREETING: "it's set" },
          });
          const env = yield* sandbox.exec('echo "$GREETING" && pwd', {
            env: { GREETING: "it's set" },
            cwd: "/tmp",
          });
          return yield* HttpServerResponse.json({
            text: yield* sandbox.readTextFile("notes/hello.txt"),
            lines: ran.stdout.trim(),
            env: env.stdout.trim().split("\n"),
            failed: (yield* sandbox.exec("exit 7")).exitCode,
          });
        }

        if (url.pathname === "/exists") {
          const sandbox = sandboxOf(yield* sandboxes.open(key));
          const found = yield* sandbox.exec("test -f notes/hello.txt");
          return yield* HttpServerResponse.json({ exists: found.exitCode === 0 });
        }

        if (url.pathname === "/start") {
          const handle = yield* sandboxes.open(key);
          const output = yield* Effect.scoped(
            Effect.gen(function* () {
              const process = yield* handle.start(
                "echo started; echo oops >&2; sleep 600; echo never",
              );
              // What it printed before it was killed is all it prints.
              const seen = yield* process.output.pipe(
                Stream.tap((part) =>
                  new TextDecoder().decode(part.data).includes("oops")
                    ? Effect.forkChild(process.kill())
                    : Effect.void,
                ),
                Stream.map((part) => `${part.fd}:${new TextDecoder().decode(part.data).trim()}`),
                Stream.runCollect,
              );
              return Array.from(seen);
            }),
          );
          return yield* HttpServerResponse.json({ output });
        }

        if (url.pathname === "/suspend") {
          yield* sandboxes.suspend(key);
          // Suspending what is not running does nothing.
          yield* sandboxes.suspend(key);
          return yield* HttpServerResponse.json({ suspended: true });
        }

        if (url.pathname === "/remove") {
          yield* sandboxes.remove(key);
          // Removing what is gone does nothing.
          yield* sandboxes.remove(key);
          return yield* HttpServerResponse.json({ removed: true });
        }

        return HttpServerResponse.text("not found", { status: 404 });
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(SandboxesLive)),
);

/**
 * A pairing AWS cannot serve: a bucket mounts in an AgentCore Runtime's
 * sessions only, and this program is a Lambda Function.
 */
export class RefusedFunction extends Lambda.Function<Lambda.Function>()("RefusedFunction") {}

export const RefusedFunctionLive = RefusedFunction.make(
  { main, functionUrl: true },
  Effect.gen(function* () {
    yield* AI.Sandboxes;
    return { fetch: Effect.succeed(HttpServerResponse.text("never served")) };
  }).pipe(
    Effect.provide(
      AI.LocalSandboxes().pipe(
        Layer.provide(AIAWS.BucketWorkspaces(S3.Bucket("RefusedOutputs", {}))),
      ),
    ),
  ),
);
