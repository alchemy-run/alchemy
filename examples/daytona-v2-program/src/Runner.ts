// src/Runner.ts
import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import * as Gateway from "alchemy/Gateway";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { Node, Python } from "./Images.ts";

/**
 * An Effect HTTP program that lives in a Daytona sandbox and runs the Python
 * code it is sent in a fresh, offline job sandbox, deleted when the request ends.
 */
export default class Runner extends DaytonaV2.Sandbox<Runner>()(
  "Runner",
  { image: Node, main: import.meta.url, public: true },
  Effect.gen(function* () {
    // init: a key scoped to sandboxes named `job-*`, minted at deploy.
    const jobs = yield* DaytonaV2.CreateSandbox(Python, { prefix: "job-" });

    /** Runs `code` in a job sandbox with no network, killed after 10 seconds. */
    const runPython = Effect.fn("runPython")(function* (code: string) {
      const job = yield* Effect.acquireRelease(
        jobs.create({
          networkPolicy: { blockAll: true },
          // Deleted by Daytona too, should this program die mid-request.
          lifecyclePolicy: { timeout: "10 minutes", onTimeout: "delete" },
        }),
        (job) => jobs.delete(job.sandboxId).pipe(Effect.ignore),
      );
      return yield* job.exec(["python3", "-c", code], { timeout: "10 seconds" });
    });

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://runner");

        if (request.method === "POST" && url.pathname === "/run") {
          const code = yield* request.text;
          return yield* runPython(code).pipe(
            Effect.flatMap(({ exitCode, stdout, stderr }) =>
              HttpServerResponse.json({ exitCode, stdout, stderr }),
            ),
            Effect.catchTag("DaytonaV2.ProcessTimedOut", () =>
              Effect.succeed(HttpServerResponse.text("timed out", { status: 408 })),
            ),
          );
        }

        if (url.pathname === "/") {
          return HttpServerResponse.text("POST Python code to /run\n");
        }
        return HttpServerResponse.text("not found", { status: 404 });
      }).pipe(Effect.scoped, Effect.orDie),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        DaytonaV2.CreateSandboxHttp,
        // The Runner runs only this program, never the code it is sent (that
        // runs in the job sandboxes), so its key may live in the sandbox.
        Gateway.Unprotected,
      ),
    ),
  ),
) {}
