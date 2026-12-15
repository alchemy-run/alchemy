import * as Pi from "@alchemy.run/pi";
import { describe, expect, test } from "@alchemy.run/test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { AgentDoc } from "@earendil-works/pi-durable";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";

class Notes extends Pi.Extension<Notes>()(
  "notes",
  {},
  Effect.succeed({
    sections: {
      note: ({ snapshot }) =>
        snapshot(AgentDoc).pipe(
          Effect.map((agent) => agent?.instructions),
          Effect.orDie,
        ),
    },
  }),
) {}

describe("Pi extension sections", { tags: ["unit", "provider:pi"] }, () => {
  test.effect("reads the latest committed document of the conversation being rendered", () =>
    Effect.gen(function* () {
      const harness = yield* Pi.Harness({ models: [], extensions: [Notes] });
      const read = yield* harness.raw;
      yield* Effect.addFinalizer(() =>
        Effect.tryPromise(() => read.close(BACKGROUND_CONTEXT)).pipe(Effect.orDie),
      );
      const first = yield* harness.createConversation({ instructions: "first" });
      const second = yield* harness.createConversation({ instructions: "second" });
      const render = Effect.fnUntraced(function* (conversation: Pi.Conversation) {
        const agent = yield* conversation.agent;
        const section = agent.sections.find((entry) => entry.key === "note")!;
        return yield* Effect.tryPromise(async () =>
          section.render(
            { conversationId: conversation.id, agent, read, env: undefined, shown: {} },
            BACKGROUND_CONTEXT,
          ),
        );
      });

      expect(yield* render(first)).toBe("first");
      expect(yield* render(second)).toBe("second");
      yield* first.configure({ instructions: "revised" });
      expect(yield* render(first)).toBe("revised");
      expect(yield* render(second)).toBe("second");
    }).pipe(Effect.scoped, Effect.provide([Pi.MemoryStorage, RuntimeContext.phantom])),
  );
});
