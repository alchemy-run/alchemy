import * as Convex from "@alchemy.run/convex";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

const Health = HttpApiGroup.make("health").add(
  HttpApiEndpoint.get("check", "/health", { success: Schema.String }),
);
const Info = HttpApiGroup.make("info").add(
  HttpApiEndpoint.get("version", "/app-version", { success: Schema.Number }),
);
export const Api = HttpApi.make("Status").add(Health, Info);
export const HealthLive = HttpApiBuilder.group(Api, "health", (handlers) =>
  Effect.gen(function* () {
    const status = yield* Config.String("SERVER_HEALTH");
    return handlers.handle("check", () => Effect.succeed(status));
  }),
);
const InfoLive = HttpApiBuilder.group(Api, "info", (handlers) =>
  handlers.handle("version", () => Effect.succeed(1)),
);
export const routes = Layer.mergeAll(HealthLive, InfoLive);
export const Diagnostics = Convex.Component("diagnostics", { functions: [], http: Api });
export default Diagnostics.make({ main: import.meta.url }, routes);
