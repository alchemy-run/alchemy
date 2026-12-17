import * as DBOS from "@alchemy.run/dbos";
import * as BunHttpServer from "@effect/platform-bun/BunHttpServer";
import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import { createHostRuntimeContext } from "alchemy/Runtime/Process";
import { RuntimeContext } from "alchemy/RuntimeContext";
import type { ObjectHost } from "alchemy/Workers/ObjectHost";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import type { HttpServerRequest } from "effect/http/HttpServerRequest";
import type { HttpServerResponse } from "effect/http/HttpServerResponse";
import type * as Scope from "effect/Scope";

type Services = ObjectHost | RuntimeContext | Scope.Scope;
type Handler = Effect.Effect<HttpServerResponse, unknown, Services | HttpServerRequest>;

/** Build the classes before launch. Announce the port only once DBOS and HTTP are serving. */
export const serve = (build: (version: 0 | 1) => Effect.Effect<Handler, unknown, Services>) =>
  Effect.gen(function* () {
    const url = yield* Config.Redacted("DATABASE_URL");
    const version = yield* Config.Literals(["0", "1"], "APP_VERSION");
    const handler = yield* build(version === "0" ? 0 : 1);
    yield* DBOS.launch(
      { name: "alchemy-test", systemDatabaseUrl: url },
      {
        applicationVersion: version,
        executorID: `alchemy-test-v${version}`,
        // Leave room for state writes while projections poll child workflows.
        systemDatabasePoolSize: 32,
        logLevel: "error",
        workflowCompletionTimeoutMS: 5_000,
      },
    );
    const server = yield* BunHttpServer.make({
      hostname: "127.0.0.1",
      port: 0,
      gracefulShutdownTimeout: "200 millis",
    });
    yield* server.serve(handler);
    if (!("port" in server.address)) return yield* Effect.die("Expected a TCP server");
    yield* Console.log(`http://127.0.0.1:${server.address.port}`);
    return yield* Effect.never;
  }).pipe(
    Effect.provide(DBOS.layerObjectHost("App")),
    Effect.provideService(RuntimeContext, createHostRuntimeContext("DBOS")("Front")),
    Effect.scoped,
    BunRuntime.runMain,
  );
