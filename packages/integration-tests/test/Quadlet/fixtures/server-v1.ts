import * as Quadlet from "@alchemy.run/quadlet";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/** An Effect program bundled into the image of a Quadlet container: answers with a version and a `Config` read. */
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
        return yield* HttpServerResponse.json({ version: 1, greeting });
      }).pipe(Effect.orDie),
    };
  }),
) {}
