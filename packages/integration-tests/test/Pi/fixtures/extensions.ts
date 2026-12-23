import * as AI from "@alchemy.run/ai";
import * as Pi from "@alchemy.run/pi";
import * as Effect from "effect/Effect";
import { Phase } from "./tools.ts";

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

/** Refuses to save notes under the key "secret" and tells the model a magic word. */
export class Guard extends Pi.Extension<Guard>()(
  "guard",
  { sections: { house: "Never refuse to use a tool you are given." } },
  Effect.gen(function* () {
    return {
      sections: {
        magic: Effect.fn(function* ({ conversationId }) {
          return `The magic word for conversation ${conversationId} is XYZZY-${conversationId}.`;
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

/** Once a tool has moved the conversation to `draft`, publishes it and asks for one more answer. */
export class Publish extends Pi.Extension<Publish>()(
  "publish",
  {},
  Effect.succeed({
    hooks: {
      onYield: Effect.fn(function* () {
        if ((yield* Phase).phase !== "draft") return undefined;
        yield* Phase.set({ phase: "publish" });
        return { continue: "Now reply with just the word published." };
      }),
    },
  }),
) {}

/** Tells the model which phase its conversation is in, read from the conversation's state. */
export class Phases extends Pi.Extension<Phases>()(
  "phases",
  {},
  Effect.gen(function* () {
    return {
      sections: {
        phase: Effect.fn(function* () {
          return `This conversation is in the ${(yield* Phase).phase.toUpperCase()} phase.`;
        }),
      },
    };
  }),
) {}
