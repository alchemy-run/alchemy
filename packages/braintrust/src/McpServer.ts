import * as McpServers from "@distilled.cloud/braintrust/mcp_servers";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { catchNotFound, ignoreNotFound } from "./internal.ts";
import type { Providers } from "./Providers.ts";

export type McpServerProps = McpServers.CreateMcpServerRequest;
export type McpServerAttrs = McpServers.MCPServer;

export type McpServer = Resource<
  "Braintrust.McpServer",
  McpServerProps,
  McpServerAttrs,
  never,
  Providers
>;

/**
 * A Braintrust MCP server — registers an external Model Context Protocol server
 * on a project so prompts and Playground sessions can call its tools.
 *
 * Changing `project_id` replaces the MCP server.
 *
 * @see https://www.braintrust.dev/docs/api-reference/mcp-servers/create-mcp-server
 *
 * ### Creating an McpServer
 * ```typescript
 * const mcp = yield* Braintrust.McpServer("DocsMcp", {
 *   project_id: project.id,
 *   name: "Docs MCP",
 *   url: "https://mcp.example.com/sse",
 *   description: "Internal documentation tools",
 * });
 * ```
 *
 * @resource
 * @product Project
 */
export const McpServer = Resource<McpServer>("Braintrust.McpServer");

export const McpServerProvider = () =>
  Provider.effect(
    McpServer,
    Effect.gen(function* () {
      const create = yield* McpServers.createMcpServer;
      const get = yield* McpServers.getMcpServerByMcpServerId;
      const update = yield* McpServers.updateMcpServer;
      const del = yield* McpServers.deleteMcpServer;

      return {
        stables: ["id", "project_id", "created"],
        diff: Effect.fn(function* ({ olds, news }) {
          if (!isResolved(news)) return undefined;
          if (olds.project_id !== news.project_id) {
            return { action: "replace" } as const;
          }
        }),
        list: () =>
          Stream.runCollect(McpServers.getMcpServer.items({})).pipe(
            Effect.map((chunk) => Array.from(chunk)),
          ),
        read: Effect.fn(function* ({ olds, output, previous }) {
          if (output?.id) {
            return yield* get({ mcp_server_id: output.id }).pipe(catchNotFound);
          }
          if (olds?.name && olds.project_id) {
            const existing = yield* McpServers.getMcpServer
              .items({
                mcp_server_name: olds.name,
              })
              .pipe(
                Stream.filter((m) => m.name === olds.name && m.project_id === olds.project_id),
                Stream.runHead,
                Effect.map(Option.getOrUndefined),
                catchNotFound,
              );
            if (existing) {
              return existing.id === previous?.id ? existing : Unowned(existing);
            }
          }
          return undefined;
        }),
        reconcile: Effect.fn(function* ({ news, output }) {
          const observed = output?.id
            ? yield* get({ mcp_server_id: output.id }).pipe(catchNotFound)
            : undefined;

          if (observed === undefined) {
            return yield* create(news);
          }

          return yield* update({
            mcp_server_id: observed.id,
            name: news.name,
            url: news.url,
            description: news.description,
          });
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({ mcp_server_id: output.id }).pipe(ignoreNotFound);
        }),
      };
    }),
  );
