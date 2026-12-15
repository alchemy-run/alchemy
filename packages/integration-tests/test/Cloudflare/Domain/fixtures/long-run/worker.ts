import { WorkerEnvironment } from "@alchemy.run/cloudflare/Workers/WorkerRuntime";
import * as Domain from "@alchemy.run/domain";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import { DeployVersion } from "@alchemy.run/domain/Cloudflare/Version";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Activity } from "effect/workflow";
import { Account, Open } from "../isolation.ts";

/** Opens an account after `seconds`, spent inside one step: one long alarm callback. */
export class LongRun extends Domain.Saga("LongRun", {
  key: Schema.String,
  input: { seconds: Schema.Number },
}) {}
export const LongRunLive = LongRun.toLayer(
  Effect.gen(function* () {
    const accounts = yield* Account;
    return Effect.fn(function* ({ key, seconds }) {
      yield* Activity.make({
        name: "open",
        execute: Effect.sleep(`${seconds} seconds`).pipe(
          Effect.andThen(accounts.send(new Open({ id: key, owner: "long-run" }))),
          Effect.asVoid,
        ),
      });
    });
  }),
);

export class Slow extends Domain.Model("Slow", { aggregates: [Account], sagas: [LongRun] }) {}

/**
 * `POST /run/<key>/<seconds>` starts a run, `GET /run/<key>` is its status,
 * `GET /account/<key>` the account it opens, `GET /move/<key>` where the
 * move of its run has got to (layout 1), and `GET /version`.
 */
export const longRunWorker = (version: string, layout: 0 | 1) =>
  Effect.gen(function* () {
    const { accounts, runs } = yield* Effect.all({ accounts: Account, runs: LongRun }).pipe(
      Effect.provide(
        Slow.layer(LongRunLive).pipe(Layer.provide(DomainCloudflare.layerDurableObjects())),
      ),
    );
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const path = new URL(request.url, "http://localhost").pathname.split("/");
        if (path[1] === "version") return HttpServerResponse.text(version);
        const key = decodeURIComponent(path[2] ?? "");
        if (path[1] === "run" && request.method === "POST") {
          yield* runs.start(key, { seconds: Number(path[3]) });
          return yield* HttpServerResponse.json({ started: true });
        }
        if (path[1] === "run") return yield* HttpServerResponse.json(yield* runs.get(key).status);
        if (path[1] === "account") return yield* HttpServerResponse.json(yield* accounts.get(key));
        if (path[1] === "move") {
          const env = (yield* WorkerEnvironment) as Record<string, any>;
          const shared = env["Slow.Domain"];
          if (shared === undefined) return yield* HttpServerResponse.json(null);
          const stub = shared.getByName(`Slow.LongRunWorkflow/${key}`);
          return yield* HttpServerResponse.json(
            yield* Effect.promise(() => stub.domainMoveState() as Promise<unknown>),
          );
        }
        return HttpServerResponse.text("Not Found", { status: 404 });
      }).pipe(
        // Answer a failure with its cause, so a failed test shows why.
        Effect.catchCause((cause) =>
          Effect.succeed(HttpServerResponse.text(Cause.pretty(cause), { status: 500 })),
        ),
      ),
    };
  }).pipe(Effect.provideService(DeployVersion, layout));
