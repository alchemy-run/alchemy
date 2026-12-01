import * as Daytona from "@alchemy.run/daytona";
import * as Effect from "effect/Effect";
import { app, WebFunctionGateway } from "../conformance/app.ts";

/** The conformance program in a Daytona sandbox, on a Web Function gateway. */
export default class GatewayedDaytona extends Daytona.Sandbox<GatewayedDaytona>()(
  "GatewayedDaytona",
  { main: import.meta.url, port: 3000, public: true },
  app.pipe(Effect.provide(WebFunctionGateway)),
) {}
