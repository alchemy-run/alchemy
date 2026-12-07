import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { Stage } from "alchemy/Stage";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

/** The Worker's logical ID; each binding's key is named `<this><purpose>ApiKey`. */
export const WorkerId = "DaytonaV2ExternalHostWorker";

/** The probe sandbox's name, unique per test stage so users and worktrees don't collide. */
export const sandboxName = (stage: string) =>
  `alchemy-ext-${stage.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-probe`;

/** The probe secret's name (secret names are env-var shaped). */
export const secretName = (stage: string) =>
  `ALCHEMY_EXT_${stage.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_PROBE`;

/**
 * A Cloudflare Worker using Daytona v2 bindings: a foreign host with no
 * platform identity, so each binding mints its own project API key at deploy
 * and binds it into the Worker as a secret. One route per behavior; each
 * answers `{ ok, result | error }` so a failure surfaces the Daytona error.
 */
export default class ExternalHostWorker extends Cloudflare.Worker<ExternalHostWorker>()(
  WorkerId,
  { main: import.meta.url, compatibility: { flags: ["nodejs_compat"] } },
  Effect.gen(function* () {
    const stage = yield* Stage;
    const boxes = yield* DaytonaV2.CreateSandbox({ prefix: "alchemy-ext-" });
    const secrets = yield* DaytonaV2.CreateSecret({ prefix: "ALCHEMY_EXT_" });
    const usage = yield* DaytonaV2.ReadUsage();

    const respond = (effect: Effect.Effect<unknown, unknown, RuntimeContext>) =>
      effect.pipe(
        Effect.flatMap((result) => HttpServerResponse.json({ ok: true, result })),
        Effect.catchCause((cause) =>
          HttpServerResponse.json({ ok: false, error: Cause.pretty(cause) }, { status: 500 }),
        ),
      );

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://worker");
        switch (url.pathname) {
          case "/sandbox/create":
            return yield* respond(
              Effect.gen(function* () {
                const box = yield* boxes.create({ name: sandboxName(stage) });
                const result = yield* box.exec("echo from-worker");
                return { sandboxId: box.sandboxId, name: box.name, stdout: result.stdout.trim() };
              }),
            );
          case "/sandbox/delete":
            return yield* respond(
              Effect.as(boxes.delete(url.searchParams.get("id") ?? ""), { deleted: true }),
            );
          case "/secret/set":
            return yield* respond(
              Effect.map(
                secrets.set({
                  name: secretName(stage),
                  value: Redacted.make("from-worker"),
                  allowedDomains: ["example.com"],
                }),
                (secret) => ({ name: secret.name }),
              ),
            );
          case "/secret/delete":
            return yield* respond(Effect.as(secrets.delete(secretName(stage)), { deleted: true }));
          case "/usage":
            return yield* respond(
              Effect.gen(function* () {
                const projectId = yield* usage.projectId;
                const orgId = yield* usage.orgId;
                const limits =
                  orgId === undefined ? undefined : yield* usage.getOrgLimits({ org_id: orgId });
                return { projectId, hasLimits: limits !== undefined };
              }),
            );
          default:
            return HttpServerResponse.text("ok");
        }
      }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        DaytonaV2.CreateSandboxHttp,
        DaytonaV2.CreateSecretHttp,
        DaytonaV2.ReadUsageHttp,
      ),
    ),
  ),
) {}
