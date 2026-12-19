import * as AI from "@alchemy.run/ai";
import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as GitHub from "@alchemy.run/github";
import * as Gateway from "alchemy/Gateway";
import { SandboxGrantTypeId } from "alchemy/Sandbox";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { Repo } from "./e2b-git.ts";

/** An image with git and nothing of ours in it. */
export class LockedBase extends Cloudflare.Container<LockedBase>()("GatewayLockedBase", {
  schedulingPolicy: "durable_object",
  image: "alpine/git:2.47.2",
}) {}

/** Sandboxes with no internet, which keep nothing. */
const SandboxLive = AICloudflare.Sandboxes(LockedBase, {
  enableInternet: false,
  snapshot: false,
}).pipe(Layer.provide(AI.EphemeralWorkspaces));

/** The Worker's gateway, for `GitHub.PushRepository` alone: the sandboxes stay on the Worker. */
const GatewayLive = Gateway.only(GitHub.PushRepository).pipe(
  Layer.provide(Cloudflare.Workers.SandboxGateway),
);

const Live = Layer.mergeAll(SandboxLive, GitHub.PushRepositoryHttp).pipe(
  Layer.provide(GatewayLive),
);

/**
 * `POST /<key>` runs one command in the sandbox of that key. With
 * `granted`, the command has what `GitHub.PushRepository` gives a sandbox,
 * as a harness gives every command of a process that mentions the binding.
 */
export default class LockedSandboxes extends Cloudflare.Worker<LockedSandboxes>()(
  "GatewayLockedSandboxes",
  { main: import.meta.url },
  Effect.gen(function* () {
    const sandboxes = yield* AI.Sandboxes;
    const repo = yield* GitHub.PushRepository(Repo);

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const [, key] = new URL(request.url, "http://api").pathname.split("/");
        if (request.method !== "POST" || key === undefined || key === "") {
          return HttpServerResponse.text("not found", { status: 404 });
        }
        const body = (yield* request.json) as { command: string; granted?: boolean };
        const granted = body.granted === true ? yield* repo[SandboxGrantTypeId].sandbox({}) : {};
        const sandbox = yield* sandboxes.open(key);
        const result = yield* sandbox.exec(body.command, {
          ...("env" in granted ? { env: granted.env } : {}),
          timeout: "60 seconds",
        });
        // The sandbox is the test's own: nothing of it outlives the command.
        yield* sandboxes.remove(key);
        return yield* HttpServerResponse.json({
          ...result,
          // Whether the command was handed anything that looks like a GitHub token.
          token: /gh[opsu]_|github_pat_|x-access-token/.test(JSON.stringify(granted)),
        });
      }).pipe(
        // Answer with the failure, so a test can say what went wrong.
        Effect.catchCause((cause) =>
          Effect.succeed(HttpServerResponse.text(Cause.pretty(cause), { status: 500 })),
        ),
      ),
    };
  }).pipe(Effect.provide(Live)),
) {}
