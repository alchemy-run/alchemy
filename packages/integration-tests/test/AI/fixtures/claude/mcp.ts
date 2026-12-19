import * as Lambda from "@alchemy.run/aws/Lambda";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import path from "pathe";

const main = path.resolve(import.meta.dirname, "mcp.ts");

/** An answer no model knows without calling the tool. */
const Lookup = Tool.make("lookup_code", {
  description: "Look up the secret code for a word. The code cannot be guessed.",
  parameters: Schema.Struct({ word: Schema.String }),
  success: Schema.Struct({ code: Schema.String }),
});

const Codes = Toolkit.make(Lookup);

const CodesLive = Codes.toLayer({
  lookup_code: ({ word }) => Effect.succeed({ code: `CODE-${word.toUpperCase()}-7391` }),
});

export class ClaudeMcpFunction extends Lambda.Function<Lambda.Function>()("ClaudeMcpFunction") {}

/** An MCP server on a Lambda Function: sessionless, so each request stands alone. */
export default ClaudeMcpFunction.make(
  { main, functionUrl: true },
  Effect.gen(function* () {
    const fetch = yield* McpServer.toolkit(Codes).pipe(
      Layer.provide(CodesLive),
      Layer.provide(
        McpServer.layerHttpRequestScoped({
          name: "codes",
          version: "1.0.0",
          path: "/mcp",
          protocols: [McpProtocol.v2026_07_28],
        }),
      ),
      HttpRouter.toHttpEffect,
      Effect.orDie,
    );
    return { fetch: fetch.pipe(Effect.scoped, Effect.orDie) };
  }),
);
