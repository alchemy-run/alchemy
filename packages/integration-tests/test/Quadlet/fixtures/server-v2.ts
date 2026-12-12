import * as Quadlet from "@alchemy.run/quadlet";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/** The same container as `server-v1.ts`, with a changed program: only the bundle differs. */
export default class Server extends Quadlet.Container<Server>()(
  "Server",
  Effect.succeed({
    main: import.meta.url,
    port: 3000,
    ports: [{ internal: 3000 }],
    environment: { GREETING: "hello" },
    restart: "on-failure" as const,
    scope: "user" as const,
  }),
  Effect.gen(function* () {
    return {
      fetch: Effect.gen(function* () {
        const greeting = yield* Config.String("GREETING");
        return yield* HttpServerResponse.json({ version: 2, greeting });
      }).pipe(Effect.orDie),
    };
  }),
) {}
