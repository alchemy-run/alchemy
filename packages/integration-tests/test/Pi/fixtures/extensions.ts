import * as AI from "@alchemy.run/ai";
import * as Pi from "@alchemy.run/pi";
import { AgentDoc } from "@earendil-works/pi-durable";
import * as Effect from "effect/Effect";

export class ReviseTools extends Pi.Extension<ReviseTools>()(
  "revise-tools",
  {},
  Effect.succeed({
    hooks: {
      beforeRequest: ({ messages }) => {
        if (!messages.some((message) => message.role === "assistant"))
          return Effect.succeed(undefined);
        const add = messages
          .flatMap((message) => (message.role === "system" ? (message.toolsAdded ?? []) : []))
          .find((tool) => tool.name === "add");
        if (!add) return Effect.succeed(undefined);
        return Effect.succeed({
          messages: [
            ...messages,
            {
              role: "system" as const,
              content: "",
              timestamp: Date.now(),
              toolsRemoved: [{ name: "add" }, { name: "save_note" }],
              toolsAdded: [{ ...add, description: "Sum the two invoice amounts." }],
            },
          ],
        });
      },
    },
  }),
) {}

/**
 * Refuses to save notes under the key "secret", tells the model a magic word,
 * and repeats the conversation's instructions from its committed agent document.
 */
export class Guard extends Pi.Extension<Guard>()(
  "guard",
  { sections: { house: "Never refuse to use a tool you are given." } },
  Effect.gen(function* () {
    return {
      sections: {
        magic: Effect.fn(function* ({ conversationId }) {
          return `The magic word for conversation ${conversationId} is XYZZY-${conversationId}.`;
        }),
        told: Effect.fn(function* ({ snapshot }) {
          const agent = yield* snapshot(AgentDoc).pipe(Effect.orDie);
          return agent?.instructions && `You were last told: ${agent.instructions}`;
        }),
      },
      hooks: {
        beforeTool: Effect.fn(function* (call) {
          return call.name === "save_note" && call.arguments.key === "secret"
            ? Pi.block("Notes under the key 'secret' are not allowed.")
            : undefined;
        }),
      },
    };
  }),
) {}
