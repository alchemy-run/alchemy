import * as AI from "@alchemy.run/ai";
import type { ModelOptions } from "@alchemy.run/ai/Model";
import { currentSession, mcpHttp } from "@alchemy.run/nanocode";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { base64ToBytes } from "alchemy/Util/base64";
import { LanguageModel, McpProtocol, McpServer, Prompt, Response, Tool, Toolkit } from "effect/ai";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { report } from "./Pdf.ts";

export class Vision extends AI.Model<Vision>()("vision") {}
export class Art extends AI.McpServer<Art>()("art") {}
export class Viewer extends AI.Process<Viewer>()("Viewer", {}) {}

export const ViewerLive = Viewer.toLayer({ description: "Inspect drawings." })`
  Identify the color in ${Art}.
`;

export const CodeViewerLive = Viewer.toLayer({
  description: "Draw in code.",
})`Use ${AI.CodeMode(Art)}.`;

export const pixel =
  "iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAIAAABMXPacAAAAxElEQVR42u3RMQ0AAAjAsPk3DTLgaDIFa1M6zAIAAAQAgAAAEAAAAgBAAAAIAAABACAAAAQAgAAAEAAAAgBAAAAIAAABACAAAAQAgAAAEAAAAgBAAAAIAAABACAAAAQAgAAAEAAAAgBAAAAIAAABAADAAgAABACAAAAQAAACAEAAAAgAAAEAIAAABACAAAAQAAACAEAAAAgAAAEAIAAABACAAAAQAAACAEAAAAgAAAEAIAAABACAAAAQAAACAEAAAAjAixYgaMOy89oM6gAAAABJRU5ErkJggg==";

const credential = (name: string) => btoa("fixture-" + name);
const drawings = Toolkit.make(
  Tool.make("draw", {
    description: "Return a solid square and the session that requested it.",
    parameters: Tool.EmptyParams,
    success: Schema.Struct({ owner: Schema.String }),
    toModelOutput: ({ owner }) => [
      Prompt.textPart({ text: owner }),
      Prompt.filePart({ mediaType: "image/png", data: base64ToBytes(pixel) }),
    ],
    dependencies: [HttpServerRequest],
  }),
  Tool.make("report", {
    description: "Return the quarterly report as a PDF.",
    parameters: Tool.EmptyParams,
    success: Schema.Struct({ pages: Schema.Number }),
  }),
);

export const artServer = McpServer.layerHttpRequestScoped({
  name: "art",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
  registrations: McpServer.toolkit(drawings, {
    content: {
      report: () => [
        {
          type: "resource",
          resource: { uri: "file:///reports/q3.pdf", mimeType: "application/pdf", blob: report },
        },
      ],
    },
  }).pipe(
    Layer.provide(
      drawings.toLayer({
        report: () => Effect.succeed({ pages: 2 }),
        draw: () =>
          Effect.map(HttpServerRequest, (request) => {
            const owner = request.headers["x-session"];
            return {
              owner:
                owner && request.headers.authorization === "Bearer " + credential(owner)
                  ? owner
                  : "Unauthorized",
            };
          }),
      }),
    ),
  ),
});

export const artClient = (http: Layer.Layer<HttpClient.HttpClient, never, RuntimeContext>) =>
  Art.layer(
    Layer.unwrap(
      Effect.map(currentSession, ({ name }) =>
        mcpHttp({
          name: "viewer",
          version: "1.0.0",
          protocol: McpProtocol.v2026_07_28,
          url: "https://art/mcp",
          headers: { "x-session": name, authorization: "Bearer " + credential(name) },
        }).pipe(Layer.provide(http)),
      ),
    ),
  );

export const usage = Response.Usage.make({
  inputTokens: { total: 1, uncached: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
});

export const draw = ({ prompt, tools }: LanguageModel.ProviderOptions) => {
  const code = tools.some((tool) => tool.name === "exec");
  const result = prompt.content
    .flatMap((message) => (message.role === "tool" ? message.content : []))
    .find((part) => part.type === "tool-result");
  if (!result) {
    return Stream.make<Array<Response.StreamPartEncoded>>(
      { type: "reasoning-start", id: "thought" },
      { type: "reasoning-delta", id: "thought", delta: "Inspect it." },
      { type: "reasoning-end", id: "thought" },
      {
        type: "tool-call",
        name: code ? "exec" : "art_draw",
        id: "toolu_draw",
        params: code
          ? {
              code: `
                const [first, second] = await Promise.all([tools.art_draw({}), tools.art_draw({})]);
                image(second.content.find(block => block.type === "image"));
                text(first.structuredContent.owner);
              `,
            }
          : {},
      },
      { type: "finish", reason: "tool-calls", usage },
    );
  }
  const image = prompt.content.some(
    (message) =>
      message.role === "user" &&
      message.content.some(
        (part) => part.type === "file" && part.mediaType === "image/png" && part.data === pixel,
      ),
  );
  return Stream.make<Array<Response.StreamPartEncoded>>(
    { type: "text-start", id: "reply" },
    {
      type: "text-delta",
      id: "reply",
      delta: image ? String(result.result).trim().split("\n").at(-1)! : "Image missing",
    },
    { type: "text-end", id: "reply" },
    { type: "finish", reason: "stop", usage },
  );
};

export const vision = (
  streamText: Parameters<typeof LanguageModel.make>[0]["streamText"],
  options: ModelOptions = { images: true },
) =>
  Vision.layer(
    Layer.effect(
      LanguageModel.LanguageModel,
      LanguageModel.make({
        generateText: () => Effect.die("Expected a streamed turn"),
        streamText,
      }),
    ),
    options,
  );
