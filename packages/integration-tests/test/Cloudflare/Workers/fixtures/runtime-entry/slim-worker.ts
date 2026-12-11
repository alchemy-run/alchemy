import { Worker } from "@alchemy.run/cloudflare/Workers/Worker";
import { Stage } from "alchemy/Stage";
import * as Telemetry from "alchemy/Telemetry";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Logger from "effect/Logger";

const captured: string[] = [];

const captureLogger = Logger.make(({ message }) => {
  captured.push(String(message));
});

export default class SlimWorker extends Worker<SlimWorker>()(
  "SlimWorker",
  {
    main: import.meta.url,
    build: {
      runtimeServices: {
        node: false,
        telemetry: false,
        logger: false,
        httpClient: false,
        rpcStream: false,
      },
    },
  },
  Effect.gen(function* () {
    const stage = yield* Stage;
    return {
      fetch: Effect.gen(function* () {
        yield* Effect.log("slim-event");
        return HttpServerResponse.text(`slim:${stage}:${captured.length}`);
      }),
    };
  }).pipe(Effect.provide(Telemetry.layer(Logger.layer([captureLogger])))),
) {}
