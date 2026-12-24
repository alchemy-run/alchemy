import { ToolCall } from "@alchemy.run/ai/Tool";
import { McpClient } from "effect/ai";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { currentSession } from "./Native.ts";

/**
 * An HTTP MCP client that sends the session and call identity in `tools/call`
 * `params._meta`. A server can use this key to store and look up a receipt.
 *
 * ### Calling an MCP server
 * **Example:** Send a key the server can deduplicate writes by
 * ```ts
 * const Mcp = Nanocode.mcpHttp({ url: "https://mcp.example.com" });
 * ```
 *
 * @layer
 * @provides McpClient.McpClient
 */
export const mcpHttp = (options: Parameters<typeof McpClient.layerHttp>[0]) =>
  Layer.effect(McpClient.McpClient)(McpClient.make(options)).pipe(
    Layer.provide(
      McpClient.http(options).pipe(
        Effect.map((http): McpClient.Transport => ({
          ...http,
          request: (message, tool) => {
            if (message.method !== "tools/call") return http.request(message, tool);
            return Effect.gen(function* () {
              const call = yield* Effect.serviceOption(ToolCall);
              if (call._tag === "None") return yield* Effect.die("Missing Nanocode tool identity");
              const session = yield* currentSession;
              const meta = message.params?._meta;
              return yield* http.request(
                {
                  ...message,
                  params: {
                    ...message.params,
                    _meta: {
                      ...(meta && typeof meta === "object" ? meta : {}),
                      "alchemy.run/idempotencyKey": session.id + "/" + call.value.callId,
                    },
                  },
                },
                tool,
              );
            });
          },
        })),
        Layer.effect(McpClient.Transport),
      ),
    ),
  );
