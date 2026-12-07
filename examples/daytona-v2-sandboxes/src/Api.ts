// src/Api.ts
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { Warm } from "./Images.ts";

const REPO = "/home/daytona/repo";

/**
 * Starts sandboxes from the Warm image at request time: a fresh one per
 * `/run`, deleted when the request ends, and one per user that stops after
 * 15 idle minutes and starts again, with their changes, on the next request.
 */
export default class Api extends Cloudflare.Worker<Api>()(
  "Api",
  { main: import.meta.url },
  Effect.gen(function* () {
    const sandboxes = yield* DaytonaV2.CreateSandbox(Warm);

    /** Runs a command in the repository, in a fresh sandbox deleted when the request ends. */
    const run = Effect.fn("run")(function* (command: string) {
      const sandbox = yield* Effect.acquireRelease(
        sandboxes.create({ lifecyclePolicy: { timeout: "10 minutes", onTimeout: "delete" } }),
        (s) => sandboxes.delete(s.sandboxId).pipe(Effect.ignore),
      );
      return yield* sandbox.exec(command, { cwd: REPO });
    });

    /** The user's sandbox `dev-{user}`: started again if it stopped, else created from Warm. */
    const userSandbox = (user: string) =>
      sandboxes.getOrCreate(`dev-${user}`, {
        persistent: true,
        labels: { user },
        lifecyclePolicy: {
          idleExpiry: "15 minutes",
          onIdleTimeout: "stop",
          timeout: "8 hours",
          onTimeout: "stop",
        },
      });

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://api");

        if (request.method === "POST" && url.pathname === "/run") {
          const command = yield* request.text;
          const result = yield* run(command);
          return yield* HttpServerResponse.json(result);
        }

        const user = /^\/users\/([a-z0-9-]+)$/.exec(url.pathname)?.[1];
        if (request.method === "DELETE" && user !== undefined) {
          const page = yield* sandboxes.search({ labels: { name: `dev-${user}` } });
          yield* Effect.forEach(page.sandboxes, (s) => sandboxes.delete(s.id));
          return HttpServerResponse.empty({ status: 204 });
        }

        const match = /^\/users\/([a-z0-9-]+)\/files\/(.+)$/.exec(url.pathname);
        if (match !== null) {
          const [, owner, file] = match as unknown as [string, string, string];
          const sandbox = yield* userSandbox(owner);
          if (request.method === "PUT") {
            const body = yield* request.text;
            yield* sandbox.files.write(`${REPO}/${file}`, body);
          }
          const content = yield* sandbox.files.readText(`${REPO}/${file}`);
          return yield* HttpServerResponse.json({ sandboxId: sandbox.sandboxId, content });
        }

        return HttpServerResponse.text("not found", { status: 404 });
      }).pipe(Effect.scoped, Effect.orDie),
    };
  }).pipe(Effect.provide(DaytonaV2.CreateSandboxHttp)),
) {}
