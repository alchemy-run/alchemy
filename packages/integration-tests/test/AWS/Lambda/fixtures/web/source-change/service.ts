import * as Lambda from "@alchemy.run/aws/Lambda";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { sourceChangeMarker } from "./marker.ts";

export class SourceChangeWeb extends Lambda.WebFunction<Lambda.WebFunction>()("SourceChangeWeb") {}

export const SourceChangeWebLive = SourceChangeWeb.make(
  { main: import.meta.url, authType: "ApplicationManaged" },
  Effect.succeed({
    fetch: Effect.succeed(HttpServerResponse.text(sourceChangeMarker)),
  }),
);

export default SourceChangeWeb.pipe(Effect.provide(SourceChangeWebLive));
