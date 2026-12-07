import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import * as Gateway from "alchemy/Gateway";
import { Stage } from "alchemy/Stage";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { fxSecretName, NodeImage, Target } from "./resources.ts";

/** The host's program; every version shares its code. */
const program = Effect.gen(function* () {
  const stage = yield* Stage;
  const secrets = yield* DaytonaV2.CreateSecret({ prefix: "ALCHEMY_FX_" });
  const target = yield* DaytonaV2.ConnectSandbox(Target);
  return {
    fetch: Effect.gen(function* () {
      const request = yield* HttpServerRequest;
      const path = new URL(request.url, "http://host").pathname;
      if (path === "/version") {
        const deployed = yield* Config.String("HOST_VERSION");
        return yield* HttpServerResponse.json({ version: deployed });
      }
      if (path === "/secret") {
        const name = `${fxSecretName(stage)}_REDEPLOY`;
        const deployed = yield* Config.String("HOST_VERSION");
        yield* secrets.set({
          name,
          value: Redacted.make(deployed),
          allowedDomains: ["example.com"],
        });
        const stored = yield* secrets.get(name);
        yield* secrets.delete(name);
        return yield* HttpServerResponse.json({ stored: stored?.name === name });
      }
      if (path === "/connect") {
        const result = yield* target.exec("echo connected");
        return yield* HttpServerResponse.json({ stdout: result.stdout.trim() });
      }
      return HttpServerResponse.text("ok");
    }).pipe(
      Effect.catch((e) => Effect.succeed(HttpServerResponse.text(String(e), { status: 500 }))),
    ),
  };
}).pipe(
  Effect.provide(
    Layer.mergeAll(
      DaytonaV2.CreateSecretHttp,
      DaytonaV2.ConnectSandboxHttp,
      // The host runs this suite's own code, so its keys may live in the sandbox.
      Gateway.Unprotected,
    ),
  ),
);

const props = (version: string) =>
  ({
    image: NodeImage,
    main: import.meta.url,
    public: true,
    env: { HOST_VERSION: version },
  }) as const;

/**
 * A binding host whose program env carries `HOST_VERSION`, so deploying
 * `RedeployHostV2` after `RedeployHostV1` redeploys the same host (one
 * logical ID) with the same bindings.
 */
export class RedeployHostV1 extends DaytonaV2.Sandbox<RedeployHostV1>()(
  "RedeployHost",
  props("v1"),
  program,
) {}

export class RedeployHostV2 extends DaytonaV2.Sandbox<RedeployHostV2>()(
  "RedeployHost",
  props("v2"),
  program,
) {}

/** The program the bundle runs. */
export default RedeployHostV1;
