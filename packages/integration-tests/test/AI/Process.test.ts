import * as AI from "@alchemy.run/ai";
import { around } from "@alchemy.run/ai/Middleware";
import { MentionTypeId, type Mentionable } from "@alchemy.run/ai/Process";
import * as Domain from "@alchemy.run/domain";
import { InMemory } from "@alchemy.run/domain/InMemory";
import * as Pi from "@alchemy.run/pi";
import { describe, expect, it } from "@alchemy.run/test";
import * as Alchemy from "alchemy";
import * as Binding from "alchemy/Binding";
import {
  CapabilityGraph,
  makeCapabilityGraph,
  observeLayerBuilds,
  observeLookups,
  reach,
  recordAcquisition,
} from "alchemy/CapabilityGraph";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { SandboxGrantTypeId, type SandboxGrantable } from "alchemy/Sandbox";
import { PlatformServices } from "alchemy/Util/PlatformServices";
import { AiError, LanguageModel, Response } from "effect/ai";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";
import * as RpcTest from "effect/rpc/RpcTest";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { rows, schema, UPGRADED, upgraded } from "../Pi/fixtures/upgrade.ts";
import * as App from "./fixtures/chat/App.ts";
import { Chat, follow } from "./fixtures/chat/Client.ts";
import { ChatHandlers } from "./fixtures/chat/Handlers.ts";
import { ChatRpcs } from "./fixtures/chat/Rpcs.ts";
import { deleting } from "./fixtures/PiNotes.ts";
import { recording } from "./fixtures/recording.ts";

class Fast extends AI.Model<Fast>()("fast") {}
class Smart extends AI.Model<Smart>()("smart") {}

/** No test here reaches a model. */
const never = Layer.succeed(LanguageModel.LanguageModel, undefined as never);
const ModelsLive = Layer.mergeAll(Fast.layer(never), Smart.layer(never));

class Add extends AI.Tool<Add>()("add", {
  description: "Add two integers.",
  parameters: Schema.Struct({ a: Schema.Number, b: Schema.Number }),
  success: Schema.Struct({ sum: Schema.Number }),
}) {}
const AddLive = Add.make(({ a, b }) => ({ sum: a + b }));

/** The part a model's stream ends with. */
const finish = (reason: Response.FinishReason): Response.FinishPartEncoded => ({
  type: "finish",
  reason,
  usage: { inputTokens: {}, outputTokens: {} },
});

class Research extends (AI.Process<Research>()("Research", {
  description: "Answer one question about the code.",
})`
  Answer the question with ${Add}.
  If it is too broad, start a ${AI.Self} on ${Fast} for each part.
`) {}

class Releasing extends (AI.Process<Releasing>()("Releasing", {
  description: "How to cut a release.",
})`
  Add the version numbers with ${Add}, then tag the commit.
`) {}

class Engineer extends AI.Process<Engineer>()("Engineer", {}) {}

const EngineerLive = Engineer.toLayer({
  description: "Implement one task.",
})`
  Implement the task you are given.
  Start a ${Research} for what you need to know. When asked to ship, follow ${Releasing}.
`;

/** Run with a recording harness, as an instance that has a runtime context. */
const run = <A, E>(
  effect: (
    harness: ReturnType<typeof recording>,
  ) => Effect.Effect<
    A,
    E,
    AI.Harness | AI.DefaultModel | Fast | Smart | Add | Engineer | RuntimeContext
  >,
) =>
  Effect.suspend(() => {
    const harness = recording();
    return effect(harness).pipe(
      Effect.provide(
        EngineerLive.pipe(
          Layer.provideMerge(
            Layer.mergeAll(harness.layer, AI.DefaultModel(Smart), AddLive, RuntimeContext.phantom),
          ),
          Layer.provideMerge(ModelsLive),
        ),
      ),
    );
  });

describe("AI.Process", { tags: ["unit"] }, () => {
  it.effect("refuses processes whose session names would overlap", () => {
    class Desk extends (AI.Process<Desk>()("Desk", { description: "Greet." })`Greet.`) {}
    class Night extends (AI.Process<Night>()("Desk/Night", { description: "Greet." })`Greet.`) {}
    class Desks extends (AI.Process<Desks>()("Desks", { description: "Greet." })`Greet.`) {}
    const added = <E, R>(both: Effect.Effect<unknown, E, R>) =>
      Effect.suspend(() =>
        both.pipe(
          Effect.catchDefect((defect) => Effect.succeed(String(defect))),
          Effect.provide(
            Layer.mergeAll(recording().layer, AI.DefaultModel(Smart), RuntimeContext.phantom).pipe(
              Layer.provideMerge(ModelsLive),
            ),
          ),
        ),
      );
    return Effect.gen(function* () {
      expect(yield* added(Effect.andThen(Desk, Night))).toContain("would overlap");
      expect(yield* added(Effect.andThen(Night, Desk))).toContain("would overlap");
      expect(yield* added(Effect.as(Effect.andThen(Desk, Desks), "apart"))).toBe("apart");
    });
  });

  it.live("processes built at the same time share one inline child", () => {
    let built = 0;
    const tools = Effect.sync(() => {
      built++;
      return [];
    }).pipe(Effect.delay("20 millis"));
    const slow: Mentionable = { [MentionTypeId]: { name: "slow", tools } };
    class Checklist extends (AI.Process<Checklist>()("Checklist", {
      description: "What to check",
    })`Check with ${slow}.`) {}
    class Reader extends AI.Process<Reader>()("Reader", {}) {}
    class Writer extends AI.Process<Writer>()("Writer", {}) {}
    return Effect.gen(function* () {
      yield* Reader;
      yield* Writer;
      // Each parent reads the checklist's mentions for itself, and it is compiled once.
      expect(built).toBe(3);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          Reader.toLayer({ description: "Read." })`Follow ${Checklist}.`,
          Writer.toLayer({ description: "Write." })`Follow ${Checklist}.`,
        ).pipe(
          Layer.provide(
            Layer.mergeAll(recording().layer, AI.DefaultModel(Smart), RuntimeContext.phantom).pipe(
              Layer.provideMerge(ModelsLive),
            ),
          ),
        ),
      ),
    );
  });

  it.live("refuses inline processes that lead back to themselves, or share a name", () => {
    type Inline = AI.InlineProcess<string, never>;
    class Ping extends (AI.Process<Ping>()("Ping", {
      description: "Ping",
    })`Follow ${(): Inline => Pong as never}.`) {}
    class Pong extends (AI.Process<Pong>()("Pong", {
      description: "Pong",
    })`Follow ${(): Inline => Ping as never}.`) {}
    class Again extends (AI.Process<Again>()("Again", {
      description: "Again",
    })`Follow ${(): Inline => Again as never}.`) {}
    const guide = (prose: string) => {
      class Guide extends (AI.Process<Guide>()("Guide", { description: "Guide" })`${prose}`) {}
      return Guide;
    };
    const First = guide("One way.");
    const Second = guide("Another way.");
    class Reader extends AI.Process<Reader>()("Reader", {}) {}
    const reader = Reader.toLayer({ description: "Read." });
    const built = (layer: Layer.Layer<Reader, never, any>) =>
      Effect.as(Reader, "built").pipe(
        Effect.provide(
          layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                recording().layer,
                AI.DefaultModel(Smart),
                RuntimeContext.phantom,
              ).pipe(Layer.provideMerge(ModelsLive)),
            ),
          ),
        ),
        Effect.catchDefect((defect) => Effect.succeed(String(defect))),
        Effect.timeoutOrElse({
          duration: "2 seconds",
          orElse: () => Effect.succeed("never finished"),
        }),
      );
    return Effect.gen(function* () {
      expect(yield* built(reader`Follow ${Ping}.`)).toContain("Ping mentions Pong mentions Ping");
      expect(yield* built(reader`Follow ${Again}.`)).toContain("Again mentions Again");
      expect(yield* built(reader`Follow ${First} or ${Second}.`)).toContain(
        'Two processes named "Guide"',
      );
      expect(yield* built(reader`Follow ${First}, then ${First} again.`)).toBe("built");
    });
  });

  it.effect("refuses two models with one name on one harness, and shares one declaration", () => {
    class Reader extends (AI.Process<Reader>()("Reader", {
      description: "Read.",
    })`Start a ${AI.Self} on ${Fast}.`) {}
    class Writer extends (AI.Process<Writer>()("Writer", {
      description: "Write.",
    })`Start a ${AI.Self} on ${Fast}.`) {}
    const OtherFast = (() => {
      class Fast extends AI.Model<Fast>()("fast") {}
      return Fast;
    })();
    class Other extends (AI.Process<Other>()("Other", {
      description: "Write on another provider.",
    })`Start a ${AI.Self} on ${OtherFast}.`) {}
    const added = <E, R>(both: Effect.Effect<unknown, E, R>) =>
      Effect.suspend(() =>
        Effect.as(both, "shared").pipe(
          Effect.catchDefect((defect) => Effect.succeed(String(defect))),
          Effect.provide(
            Layer.mergeAll(recording().layer, AI.DefaultModel(Smart), RuntimeContext.phantom).pipe(
              Layer.provideMerge(Layer.merge(ModelsLive, OtherFast.layer(never))),
            ),
          ),
        ),
      );
    return Effect.gen(function* () {
      expect(yield* added(Effect.andThen(Reader, Other))).toContain('Two models named "fast"');
      expect(yield* added(Effect.andThen(Reader, Writer))).toBe("shared");
    });
  });

  it.effect("steers and interrupts the session it names", () =>
    run((harness) =>
      Effect.gen(function* () {
        const session = (yield* Research).get("q1");
        yield* session.send("Where is the parser?");
        yield* session.steer("Only look in src.");
        yield* session.interrupt;

        const recorded = harness.sessions.get("Research/q1")!;
        expect(recorded.messages).toEqual([
          { text: "Where is the parser?", model: "smart" },
          { text: "Only look in src.", model: "smart", steered: true },
        ]);
        expect(recorded.interrupts).toBe(1);
      }),
    ),
  );

  it.effect("reports its status, then its items after a seq", () =>
    run(() =>
      Effect.gen(function* () {
        const session = (yield* Research).get("q1");
        yield* session.send("one");
        yield* session.send("two");
        yield* session.send("three");

        const events = yield* Stream.runCollect(session.events({ after: 1 }));
        expect(Array.from(events)).toEqual([
          { type: "status", status: "idle", queued: [] },
          { type: "item", seq: 2, item: { type: "user", text: "two" } },
          { type: "item", seq: 3, item: { type: "user", text: "three" } },
        ]);
      }),
    ),
  );

  it.effect("pages its history in either order", () =>
    run(() =>
      Effect.gen(function* () {
        const session = (yield* Research).get("q1");
        yield* session.send("one");
        yield* session.send("two");
        yield* session.send("three");

        const first = yield* session.history({ take: 2 });
        expect(first.items.map((entry) => entry.seq)).toEqual([1, 2]);
        expect(first.next).toBe(2);
        const rest = yield* session.history({ take: 2, after: first.next! });
        expect(rest.items.map((entry) => entry.seq)).toEqual([3]);
        expect(rest.next).toBeUndefined();

        const newest = yield* session.history({ take: 2, order: "desc" });
        expect(newest.items.map((entry) => entry.seq)).toEqual([3, 2]);
      }),
    ),
  );

  it.effect("serves a session as an RPC group a user defines", () =>
    run((harness) =>
      Effect.gen(function* () {
        const session = (yield* Research).get("q1");
        const client = yield* RpcTest.makeClient(ChatRpcs).pipe(
          Effect.provide(ChatHandlers(session)),
        );
        yield* client.send({ text: "one", requestId: "a" });
        yield* client.send({ text: "one", requestId: "a" });
        yield* client.steer({ text: "two", requestId: "b" });
        yield* client.interrupt();

        expect(
          harness.sessions.get("Research/q1")!.messages.map((message) => message.text),
        ).toEqual(["one", "two"]);
        expect(harness.sessions.get("Research/q1")!.interrupts).toBe(1);
        // The session's own Schemas cross the wire unchanged.
        const events = yield* follow({ after: 1 }).pipe(
          Stream.provideService(Chat, client),
          Stream.runCollect,
        );
        expect(Array.from(events)).toEqual([
          { type: "status", status: "idle", queued: [] },
          { type: "item", seq: 2, item: { type: "user", text: "two" } },
        ]);
        expect((yield* client.history({ take: 1, order: "desc" })).items).toEqual([
          { seq: 2, item: { type: "user", text: "two" } },
        ]);
      }).pipe(Effect.scoped),
    ),
  );

  it.effect("a Foldkit Model is built from a session's events", () =>
    Effect.sync(() => {
      const events: ReadonlyArray<AI.SessionEvent> = [
        {
          type: "status",
          status: "working",
          queued: [{ id: "7", text: "next", delivery: "queue" }],
        },
        { type: "item", seq: 1, item: { type: "user", text: "one" } },
        { type: "status", status: "idle", queued: [] },
      ];
      const model = events.reduce(
        (model, event) => App.update(model, App.Message.ReceivedSessionEvent({ event })).model,
        App.init({ page: "p" }).model,
      );
      expect(model.status).toBe("idle");
      expect(model.queued).toEqual([]);
      expect(model.items).toEqual([{ seq: 1, item: { type: "user", text: "one" } }]);

      // Each click is one Command, named so a retry is not run twice.
      const sent = App.update({ ...model, draft: "two" }, App.Message.ClickedSend());
      expect(sent.model.sent).toBe(1);
      expect(sent.commands?.map((command) => command.name)).toEqual(["Send"]);
    }),
  );

  it.effect("a session nobody started is idle and empty", () =>
    run(() =>
      Effect.gen(function* () {
        const session = (yield* Research).get("nobody");
        const events = yield* Stream.runCollect(session.events());
        expect(Array.from(events)).toEqual([{ type: "status", status: "idle", queued: [] }]);
        expect(yield* session.history()).toEqual({ items: [] });
      }),
    ),
  );

  it.effect("deletes a session: its harness no longer has it, and its key is empty again", () =>
    run((harness) =>
      Effect.gen(function* () {
        const research = yield* Research;
        yield* research.get("q1").send("Where is the parser?");
        yield* research.get("q2").send("Where is the lexer?");

        yield* research.delete("q1");
        // Only that session went, and the harness was asked to forget it.
        expect([...harness.sessions.keys()]).toEqual(["Research/q2"]);
        const session = research.get("q1");
        expect(yield* session.history()).toEqual({ items: [] });
        expect(yield* session.status).toEqual({ status: "idle", queued: [] });

        // A key nobody used, and one already deleted: nothing to do.
        yield* research.delete("nobody");
        yield* research.delete("q1");
        expect([...harness.sessions.keys()]).toEqual(["Research/q2"]);

        // The key starts over: none of what the deleted session held comes back.
        yield* session.send("Where is the printer?");
        expect(harness.sessions.get("Research/q1")!.messages).toEqual([
          { text: "Where is the printer?", model: "smart" },
        ]);
      }),
    ),
  );

  it.effect("is told what to do in the messages it is sent", () =>
    run((harness) =>
      Effect.gen(function* () {
        const research = yield* Research;
        yield* research.get("q1").send("Where is the parser?");

        expect(harness.sessions.get("Research/q1")!.messages).toEqual([
          { text: "Where is the parser?", model: "smart" },
        ]);
      }),
    ),
  );

  it.effect("renders each mention as the model reads it", () =>
    run((harness) =>
      Effect.gen(function* () {
        const research = yield* Research;
        yield* research.get("q1").send("x");

        const { instructions } = harness.sessions.get("Research/q1")!;
        expect(instructions).toContain(
          "Answer the question with `rec_add`.\nIf it is too broad, start a Research on `fast` for each part.",
        );
        expect(instructions).toContain("- Research: Answer one question about the code.");
      }),
    ),
  );

  it.effect("starts on the model its starter names", () =>
    run((harness) =>
      Effect.gen(function* () {
        const research = yield* Research;
        yield* research.start("q1", { model: Fast });
        yield* research.get("q1").send("x");

        expect(harness.sessions.get("Research/q1")!.messages[0]!.model).toBe("fast");
      }),
    ),
  );

  it.effect("does nothing when the key already started", () =>
    run((harness) =>
      Effect.gen(function* () {
        const research = yield* Research;
        yield* research.start("q1", { model: Fast });
        yield* research.start("q1", { model: Smart });
        yield* research.get("q1").send("x");

        expect(harness.sessions.get("Research/q1")!.messages[0]!.model).toBe("fast");
      }),
    ),
  );

  it.effect("sends and prompts a session", () =>
    run((harness) =>
      Effect.gen(function* () {
        const engineer = yield* Engineer;
        yield* engineer.get("t1").send("Rename the flag.", { requestId: "c-1" });
        yield* engineer.get("t1").send("Rename the flag.", { requestId: "c-1" });
        const reply = yield* engineer.get("t1").prompt("Done?");

        expect(reply.text).toBe("echo: Done?");
        expect(harness.sessions.get("Engineer/t1")!.messages.map((each) => each.text)).toEqual([
          "Rename the flag.",
          "Done?",
        ]);
      }),
    ),
  );

  it.effect("opens the harness once, with what every process mentions", () =>
    run((harness) =>
      Effect.gen(function* () {
        const engineer = yield* Engineer;
        yield* engineer.get("t1").send("x");
        yield* engineer.get("t2").send("y");

        expect(harness.opened).toHaveLength(1);
        expect(harness.opened[0]!.models.toSorted()).toEqual(["fast", "smart"]);
        expect(harness.opened[0]!.tools.toSorted()).toEqual([
          "add",
          "follow_engineer",
          "send_releasing",
          "send_research",
          "start_releasing",
          "start_research",
        ]);
      }),
    ),
  );

  it.effect("gives a session the tools of the processes it may follow", () =>
    run((harness) =>
      Effect.gen(function* () {
        const engineer = yield* Engineer;
        yield* engineer.get("t1").send("x");

        expect(harness.sessions.get("Engineer/t1")!.tools).toContain("add");
      }),
    ),
  );

  it.effect("follows a process by reading its prose", () =>
    run((harness) =>
      Effect.gen(function* () {
        const engineer = yield* Engineer;
        yield* engineer.get("t1").send("x");

        const followed = yield* harness.call("follow_engineer", { process: "Releasing" });
        expect(followed.structured).toEqual({
          instructions: "Add the version numbers with `rec_add`, then tag the commit.",
        });
      }),
    ),
  );

  it.effect("starts a process as a session of its own", () =>
    run((harness) =>
      Effect.gen(function* () {
        const engineer = yield* Engineer;
        yield* engineer.get("t1").send("x");

        const named = yield* harness.call("start_research", {
          text: "Where is the parser?",
          session: "parser",
          model: "fast",
        });
        expect(named.structured).toEqual({ session: "parser" });
        expect(harness.sessions.get("Research/parser")!.messages).toEqual([
          { text: "Where is the parser?", requestId: "start", model: "fast" },
        ]);

        // Without a name, the session is named after the call, so a replayed call starts nothing new.
        const unnamed = yield* harness.call("start_research", { text: "y" }, "call-7");
        expect(unnamed.structured).toEqual({ session: "call-7" });
        expect(harness.sessions.has("Research/call-7")).toBe(true);
      }),
    ),
  );

  it.effect("takes only the models its own prose or a process that starts it mentions", () => {
    class Slow extends AI.Model<Slow>()("slow") {}
    class Writer extends (AI.Process<Writer>()("Writer", {
      description: "Write it up.",
    })`Write on ${Slow}.`) {}
    class Editor extends (AI.Process<Editor>()("Editor", {
      description: "Edit it.",
    })`Start a ${Writer} on ${Fast} for each page.`) {}
    return run((harness) =>
      Effect.gen(function* () {
        const editor = yield* Editor;
        const writer = yield* Writer;
        const research = yield* Research;
        const refused = [
          research.start("q1", { model: Slow }),
          research.get("q1").send("x", { model: Slow }),
          research.get("q1").prompt("x", { model: Slow }),
        ];
        for (const each of refused) {
          expect((yield* Effect.flip(each)).message).toBe(
            "Research does not mention the model slow.",
          );
        }
        expect(harness.sessions.has("Research/q1")).toBe(false);

        yield* writer.start("w1", { model: Slow });
        expect(harness.sessions.get("Writer/w1")!.model).toBe("slow");
        // Writer's prose does not mention it: Editor's grants it.
        yield* editor.get("e1").send("x");
        yield* harness.call("start_writer", { text: "Page 1.", session: "w2", model: "fast" });
        expect(harness.sessions.get("Writer/w2")!.model).toBe("fast");
      }).pipe(Effect.provide(Slow.layer(never))),
    );
  });

  it.effect("sends a message to a session it started", () =>
    run((harness) =>
      Effect.gen(function* () {
        const engineer = yield* Engineer;
        yield* engineer.get("t1").send("x");
        yield* harness.call("start_research", { text: "q", session: "s" });

        const sent = yield* harness.call("send_research", { session: "s", text: "Narrow it." });
        expect(sent.structured).toEqual({ sent: true });
        const refused = yield* harness.call("send_research", { session: "nope", text: "?" });
        expect(refused.structured).toEqual({ sent: false });
        expect(harness.sessions.has("Research/nope")).toBe(false);
        expect(harness.sessions.get("Research/s")!.messages.map((each) => each.text)).toEqual([
          "q",
          "Narrow it.",
        ]);
      }),
    ),
  );

  it.effect("mentioning a command behind no middleware needs no start", () =>
    Effect.suspend(() => {
      class Noted extends Domain.Event("Noted", { text: Schema.String }) {}
      class Note extends Domain.Command("Note", {
        input: { id: Schema.String, text: Schema.String },
        events: [Noted],
        rejects: [],
      }) {}
      class Pad extends Domain.Aggregate("Pad", {
        id: Schema.String,
        state: Schema.Struct({ notes: Schema.Number }),
        initial: { notes: 0 },
        commands: [Note],
        keyOf: (command) => command.id,
        decide: { Note: (_, command) => [new Noted({ text: command.text })] },
        evolve: { Noted: (pad) => ({ notes: pad.notes + 1 }) },
      }) {}
      class Pads extends Domain.Model("Pads", { aggregates: [Pad] }) {}
      class Scribe extends (AI.Process<Scribe>()("Scribe", { description: "Take notes." })`
        Write each thing you are told with ${() => Pads.Note}.
        Use ${() => Pads.Note} again for the next note.
      `) {}
      const harness = recording();
      return Effect.gen(function* () {
        const scribe = yield* Scribe;
        // Nothing it mentions asks who is calling, so it acts as nobody.
        yield* scribe.get("a").send("Remember the milk.");
        expect(harness.opened[0]!.tools).toEqual(["Pads_Note_send"]);
        expect(harness.sessions.get("Scribe/a")!.messages).toEqual([
          { text: "Remember the milk.", model: "smart" },
        ]);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(harness.layer, AI.DefaultModel(Smart), RuntimeContext.phantom).pipe(
            Layer.provideMerge(Layer.mergeAll(ModelsLive, Pads.layer(Layer.empty))),
            Layer.provideMerge(InMemory),
            Layer.provideMerge(SecureRandom.layerWebCrypto),
          ),
        ),
      );
    }),
  );

  it.effect("a command mentioned in a tool group or code mode is given as its tool", () =>
    Effect.suspend(() => {
      class Noted extends Domain.Event("Noted", { text: Schema.String }) {}
      class Note extends Domain.Command("Note", {
        input: { id: Schema.String, text: Schema.String },
        events: [Noted],
        rejects: [],
        reply: { notes: Schema.Number },
      }) {}
      class Pad extends Domain.Aggregate("Pad", {
        id: Schema.String,
        state: Schema.Struct({ notes: Schema.Number }),
        initial: { notes: 0 },
        commands: [Note],
        keyOf: (command) => command.id,
        decide: { Note: (_, command) => [new Noted({ text: command.text })] },
        evolve: { Noted: (pad) => ({ notes: pad.notes + 1 }) },
        reply: { Note: (pad) => ({ notes: pad.notes }) },
      }) {}
      class Pads extends Domain.Model("Pads", { aggregates: [Pad] }) {}
      const Notes = AI.ToolGroup(Pads.Note, Add);
      class Scribe extends (AI.Process<Scribe>()("Scribe", { description: "Take notes." })`
        Your tools are ${Notes}. To write many at once, write a program over ${AI.CodeMode(Notes)}.
      `) {}
      const calls = [
        { name: "Pads_Note_send", params: { commandId: "n-1", input: { id: "p", text: "milk" } } },
        {
          name: "codemode",
          params: {
            code: 'const result = await tools.Pads_Note_send({ commandId: "n-2", input: { id: "p", text: "bread" } }); console.log("count=" + result.reply.notes);',
          },
        },
      ];
      let instructions = "";
      const writer = Layer.effect(
        LanguageModel.LanguageModel,
        LanguageModel.make({
          generateText: () => Effect.succeed([]),
          streamText: ({ prompt }) => {
            instructions ||= JSON.stringify(prompt);
            const call = calls.shift();
            const parts: Array<Response.StreamPartEncoded> =
              call === undefined
                ? [
                    { type: "text-start", id: "done" },
                    { type: "text-delta", id: "done", delta: "Done" },
                    { type: "text-end", id: "done" },
                    finish("stop"),
                  ]
                : [
                    { type: "tool-call", id: call.name, ...call, providerExecuted: false },
                    finish("tool-calls"),
                  ];
            return Stream.fromIterable(parts);
          },
        }),
      );
      return Effect.gen(function* () {
        const session = (yield* Scribe).get("a");
        yield* session.prompt("Remember the milk and bread.");
        expect(instructions).toContain(
          "Your tools are `Pads_Note_send`, `add`. To write many at once, write a program over `Pads_Note_send`, `add`.",
        );
        const results = (yield* session.history()).items
          .map(({ item }) => item)
          .filter((item) => item.type === "tool");
        expect(results).toMatchObject([
          { name: "Pads_Note_send", isError: false },
          { name: "codemode", isError: false, output: expect.stringContaining("count=2") },
        ]);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Pi.HarnessLive,
            AI.DefaultModel(Smart),
            AddLive,
            AI.CodeModeAsync.pipe(Layer.provide(AI.EvalQuickJS())),
            RuntimeContext.phantom,
          ).pipe(
            Layer.provide(Pi.MemoryStorage),
            Layer.provideMerge(Layer.mergeAll(Smart.layer(writer), Pads.layer(Layer.empty))),
            Layer.provideMerge(InMemory),
            Layer.provideMerge(SecureRandom.layerWebCrypto),
          ),
        ),
      );
    }),
  );

  it.effect("a plan can list a process with the tools it mentions and what each binds", () =>
    Effect.suspend(() => {
      class Lookup extends AI.Tool<Lookup>()("lookup", {
        description: "Look a word up.",
        parameters: Schema.Struct({ word: Schema.String }),
        success: Schema.Struct({ meaning: Schema.String }),
      }) {}
      class Unused extends AI.Tool<Unused>()("unused", {
        description: "Never mentioned.",
        parameters: Schema.Struct({}),
        success: Schema.Struct({}),
      }) {}
      // Each tool's Layer binds something while it is built.
      const bound = (binding: string) =>
        Effect.as(recordAcquisition({ binding, targets: ["Test.Table(words)"] }), () => ({
          meaning: "",
        }));
      const LookupLive = Lookup.make(bound("Test.GetItem"));
      const UnusedLive = Unused.make(bound("Test.DeleteItem") as never);
      class Glossary extends (AI.Process<Glossary>()("Glossary", { description: "Define words." })`
        Define the word with ${Lookup}.
      `) {}
      class Editor extends (AI.Process<Editor>()("Editor", { description: "Edit a text." })`
        Fix the text. For a word you do not know, start a ${Glossary}.
      `) {}

      const graph = makeCapabilityGraph();
      const harness = recording();
      return Effect.gen(function* () {
        yield* Editor;
        const terms = graph.describe();
        // A process refers to what it mentions, and to the tools of a process
        // it may follow: following one, it calls them itself. A tool nobody
        // mentions is a term no reference points at.
        expect(terms.map((term) => [term.id, term.references.map((each) => each.to)])).toEqual([
          ["Process:Editor", ["Process:Glossary", "Tool:lookup"]],
          ["Process:Glossary", ["Tool:lookup"]],
          ["Tool:lookup", []],
          ["Tool:unused", []],
        ]);
        expect(terms.find((term) => term.id === "Tool:lookup")!.bindings).toEqual([
          { binding: "Test.GetItem", targets: ["Test.Table(words)"], via: [] },
        ]);
        // What a process reaches is what the terms it refers to reach.
        expect(reach(terms, "Process:Editor")).toEqual([
          {
            binding: "Test.GetItem",
            targets: ["Test.Table(words)"],
            via: ["Tool lookup"],
          },
        ]);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            harness.layer,
            AI.DefaultModel(Smart),
            LookupLive,
            UnusedLive,
            RuntimeContext.phantom,
          ).pipe(Layer.provideMerge(ModelsLive)),
        ),
        // As a runtime's program is run at plan time.
        observeLookups(graph),
        Effect.provideService(
          Layer.CurrentMemoMap,
          observeLayerBuilds(Layer.makeMemoMapUnsafe(), graph),
        ),
        Effect.provideService(CapabilityGraph, graph),
      );
    }),
  );

  it.effect("a mentioned binding is given to the sandbox of the process's sessions", () =>
    Effect.suspend(() => {
      /** A binding a sandbox's own programs use: it gives them an environment. */
      interface Reach extends Binding.Service<
        Reach,
        "Test.Reach",
        (name: string) => Effect.Effect<SandboxGrantable>
      > {}
      const Reach = Binding.Service<Reach>("Test.Reach");
      let read = 0;
      const ReachLive = Layer.succeed(Reach, (name: string) =>
        Effect.succeed({
          [SandboxGrantTypeId]: {
            mention: Effect.succeed(`\`reach ${name}\``),
            // A credential that is new each time it is read. A variable the
            // bindings share is the binding's to combine: each adds to `REACHES`.
            sandbox: (env: Readonly<Record<string, string>>) =>
              Effect.sync(() => ({
                env: {
                  ...env,
                  [`REACH_${name.toUpperCase()}`]:
                    env[`REACH_${name.toUpperCase()}`] ?? `token-${++read}`,
                  REACHES: [env.REACHES, name].filter(Boolean).join(","),
                },
              })),
          },
        }),
      );

      class Shipping extends (AI.Process<Shipping>()("Shipping", { description: "Ship it." })`
        Ship with ${Reach("api")} and ${Reach("web")}.
      `) {}
      class Talking extends (AI.Process<Talking>()("Talking", { description: "Talk." })`
        Answer in one sentence.
      `) {}

      const harness = recording();
      /** A sandbox that reports the environment each command ran with. */
      const ran: Array<Record<string, string> | undefined> = [];
      const sandbox = {
        exec: (_command: string | ReadonlyArray<string>, options?: AI.ExecOptions) =>
          Effect.sync(() => {
            ran.push(options?.env);
            return { exitCode: 0, stdout: "", stderr: "" };
          }),
      } as unknown as AI.Sandbox["Service"];

      return Effect.gen(function* () {
        const shipping = yield* Shipping;
        yield* Talking;
        yield* shipping.get("a").prompt("Go");

        // The model reads what each binding lets the sandbox do.
        expect(harness.sessions.get("Shipping/a")!.instructions).toBe(
          "Ship with `reach api` and `reach web`.",
        );

        // Every command of the session's sandbox runs with what both gave, in the order they are mentioned.
        const granted = harness.sandboxOf("Shipping/a", sandbox);
        yield* granted.exec("git push");
        expect(ran[0]).toEqual({ REACH_API: "token-1", REACH_WEB: "token-2", REACHES: "api,web" });
        // Each is read again for the next command, on top of what the command sets.
        yield* granted.exec("git push", { env: { REACH_API: "mine", REACHES: "cli" } });
        expect(ran[1]).toEqual({ REACH_API: "mine", REACH_WEB: "token-3", REACHES: "cli,api,web" });

        // A process that mentions no binding gives its sandbox nothing.
        expect(harness.sandboxOf("Talking/a", sandbox)).toBe(sandbox);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            harness.layer,
            AI.DefaultModel(Smart),
            RuntimeContext.phantom,
            ReachLive,
            Layer.succeed(AI.Sandboxes, undefined as never),
          ).pipe(Layer.provideMerge(ModelsLive)),
        ),
      );
    }),
  );

  it.effect("a session that acts as nobody needs no start", () =>
    Effect.suspend(() => {
      class Chat extends (AI.Process<Chat>()("Chat", { description: "Talk." })`
        Answer in one sentence.
      `) {}
      const harness = recording();
      return Effect.gen(function* () {
        const chat = yield* Chat;
        const reply = yield* chat.get("a").prompt("Hello");

        expect(reply.text).toBe("echo: Hello");
        expect(harness.sessions.get("Chat/a")!.instructions).toBe("Answer in one sentence.");
      }).pipe(
        Effect.provide(
          Layer.mergeAll(harness.layer, AI.DefaultModel(Smart), RuntimeContext.phantom).pipe(
            Layer.provideMerge(ModelsLive),
          ),
        ),
      );
    }),
  );
});

// ---------------------------------------------------------------- acting for someone

/** Who a session works for: the user's own request context. */
class Customer extends Alchemy.RequestContext<Customer>()("Test/Customer", Schema.String) {}
/** What the caller's own request provides, which no session is given. */
class Trace extends Alchemy.RequestContext<Trace>()("Test/Trace", Schema.String) {}
class Unauthenticated extends Schema.TaggedError<Unauthenticated>()("Unauthenticated", {}) {}
/** Says who is calling. With no Layer where the process runs, the session's `as` answers it. */
class Session extends RpcMiddleware.Service<Session, { provides: Customer }>()("Test/Session", {
  error: Unauthenticated,
}) {}

class Suspended extends Schema.TaggedError<Suspended>()("Suspended", { customer: Schema.String }) {}
/** Checks something about whoever `Session` says is calling. */
class Standing extends RpcMiddleware.Service<Standing, { requires: Customer }>()("Test/Standing", {
  error: Suspended,
}) {}
const StandingLive = Layer.succeed(Standing, (effect) =>
  Effect.flatMap(Effect.service(Customer), (customer) =>
    customer === "mallory" ? Effect.fail(new Suspended({ customer })) : effect,
  ),
);

class WhoAmI extends AI.Tool<WhoAmI>()("who_am_i", {
  description: "Say who you work for.",
  parameters: Schema.Struct({}),
  success: Schema.Struct({ customer: Schema.String }),
  middleware: [Session, Standing],
}) {}
const WhoAmILive = WhoAmI.make(
  Effect.fn(function* () {
    return { customer: yield* Customer };
  }),
);

class Concierge extends (AI.Process<Concierge>()("Concierge", {
  description: "Help one customer.",
  as: [Customer],
})`
  Find out who you work for with ${WhoAmI}.
`) {}

describe("AI.Process: middleware on what it mentions", { tags: ["unit", "local"] }, () => {
  it.effect("refuses a call when the session was started without the identity it needs", () =>
    Effect.gen(function* () {
      let calls = 0;
      const call = (as: Record<string, string> | undefined) =>
        around([Session], Context.empty(), { name: "guarded", as })(
          Effect.sync(() => {
            calls++;
          }),
        );
      expect(yield* Effect.flip(call(undefined))).toMatchObject({ _tag: "HarnessError" });
      // What a restored session with no stored identity is given.
      expect(yield* Effect.flip(call({}))).toMatchObject({ _tag: "HarnessError" });
      expect(calls).toBe(0);
      yield* call({ "Test/Customer": "ada" });
      expect(calls).toBe(1);
    }),
  );
  const run = <A, E>(effect: (harness: ReturnType<typeof recording>) => Effect.Effect<A, E, any>) =>
    Effect.suspend(() => {
      const harness = recording();
      return effect(harness).pipe(
        Effect.provide(
          Layer.mergeAll(
            harness.layer,
            AI.DefaultModel(Smart),
            WhoAmILive,
            StandingLive,
            RuntimeContext.phantom,
          ).pipe(Layer.provideMerge(ModelsLive)),
        ),
      ) as Effect.Effect<A, E>;
    });

  it.effect("runs a tool's middleware as whoever the session was started as", () =>
    run((harness) =>
      Effect.gen(function* () {
        const concierge = yield* Concierge;
        yield* concierge
          .start("ada", { as: Customer.context("ada") })
          .pipe(Effect.provide(Trace.context("request-1")));

        const answer = yield* harness.call("who_am_i", {}, "call-1", "Concierge/ada");
        expect(answer).toMatchObject({ isError: false, structured: { customer: "ada" } });
        // What the session acts as is stored beside it, never shown to the model.
        expect(harness.values.get("as:Concierge/ada")).toBe(
          JSON.stringify({ "Test/Customer": "ada" }),
        );
        expect(harness.sessions.get("Concierge/ada")?.messages ?? []).toEqual([]);
      }),
    ),
  );

  it.effect("gives a middleware's refusal to the model as the tool's error", () =>
    run((harness) =>
      Effect.gen(function* () {
        const concierge = yield* Concierge;
        yield* concierge.start("mallory", { as: Customer.context("mallory") });

        const answer = yield* harness.call("who_am_i", {}, "call-1", "Concierge/mallory");
        expect(answer).toMatchObject({
          isError: true,
          structured: { _tag: "Suspended", customer: "mallory" },
        });
      }),
    ),
  );

  it.effect("refuses to start a session without who it acts as", () =>
    run(() =>
      Effect.gen(function* () {
        const concierge = yield* Concierge;
        // @ts-expect-error `WhoAmI` is behind `Session`, so a session is started as a Customer
        const error = yield* Effect.flip(concierge.start("ada"));
        expect(error.message).toContain("acts as someone");
      }),
    ),
  );

  it.effect("runs the middleware of a tool a program calls, in code mode", () =>
    Effect.suspend(() => {
      class Scripter extends (AI.Process<Scripter>()("Scripter", {
        description: "Script.",
        as: [Customer],
      })`
        Find out who you work for from a program, with ${AI.CodeMode(WhoAmI)}.
      `) {}
      const harness = recording();
      return Effect.gen(function* () {
        const scripter = yield* Scripter;
        // @ts-expect-error `WhoAmI` is behind `Session` in code mode too
        expect((yield* Effect.flip(scripter.start("bob"))).message).toContain("acts as someone");
        yield* scripter.start("ada", { as: Customer.context("ada") });

        const answer = yield* harness.call("who_am_i", {}, "call-1", "Scripter/ada");
        expect(answer).toMatchObject({ isError: false, structured: { customer: "ada" } });
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            harness.layer,
            AI.DefaultModel(Smart),
            WhoAmILive,
            StandingLive,
            Layer.succeed(AI.CodeModeConvention, undefined as never),
            RuntimeContext.phantom,
          ).pipe(Layer.provideMerge(ModelsLive)),
        ),
      );
    }),
  );

  it.effect("starts a process it mentions as whoever it acts as", () =>
    Effect.suspend(() => {
      class Front extends (AI.Process<Front>()("Front", { description: "Greet.", as: [Customer] })`
        Hand every customer to a ${Concierge}.
      `) {}
      const harness = recording();
      return Effect.gen(function* () {
        const front = yield* Front;
        // @ts-expect-error a Concierge acts as a Customer, so a Front must be started as one
        expect((yield* Effect.flip(front.start("bob"))).message).toContain("acts as someone");
        yield* front.start("ada", { as: Customer.context("ada") });

        yield* harness.call(
          "start_concierge",
          { text: "Help.", session: "c1" },
          "call-1",
          "Front/ada",
        );
        const answer = yield* harness.call("who_am_i", {}, "call-2", "Concierge/c1");
        expect(answer).toMatchObject({ isError: false, structured: { customer: "ada" } });
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            harness.layer,
            AI.DefaultModel(Smart),
            WhoAmILive,
            StandingLive,
            RuntimeContext.phantom,
          ).pipe(Layer.provideMerge(ModelsLive)),
        ),
      );
    }),
  );

  it.effect("starts a process hosted in an instance of its own as whoever it acts as", () =>
    Effect.suspend(() => {
      class Clerk extends AI.Process<Clerk>()("Clerk", { as: [Customer] }) {}
      class Lobby extends (AI.Process<Lobby>()("Lobby", { description: "Greet.", as: [Customer] })`
        Hand every customer to a ${Clerk}.
      `) {}
      const front = recording();
      const back = recording();
      // The Clerk's prose lives with its own harness, in an instance of its own.
      const ClerkHosted = AI.MemorySessions(
        Clerk.toLayer({ description: "Help one customer." })`
          Find out who you work for with ${WhoAmI}.
        `.pipe(
          Layer.provide(
            Layer.mergeAll(back.layer, AI.DefaultModel(Smart), WhoAmILive, StandingLive).pipe(
              Layer.provideMerge(ModelsLive),
            ),
          ),
        ),
      );
      return Effect.gen(function* () {
        const lobby = yield* Lobby;
        // @ts-expect-error a Clerk acts as a Customer, so a Lobby must be started as one
        expect((yield* Effect.flip(lobby.start("bob"))).message).toContain("acts as someone");
        yield* lobby.start("ada", { as: Customer.context("ada") });

        yield* front.call("start_clerk", { text: "Help.", session: "k1" }, "call-1", "Lobby/ada");
        const answer = yield* back.call("who_am_i", {}, "call-2", "Clerk/k1");
        expect(answer).toMatchObject({ isError: false, structured: { customer: "ada" } });
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            front.layer,
            AI.DefaultModel(Smart),
            ClerkHosted,
            RuntimeContext.phantom,
          ).pipe(Layer.provideMerge(ModelsLive)),
        ),
      );
    }),
  );

  it("types what a handler may read, and what running the process requires", () => {
    type Requires<P> = P extends Effect.Effect<any, any, infer R> ? R : never;
    // A middleware that checks something needs a Layer; one that says who is calling does not.
    const needsStanding: Standing extends Requires<typeof Concierge> ? true : false = true;
    const needsSession: Session extends Requires<typeof Concierge> ? true : false = false;
    // Only a tool that lists `Session` may read `Customer`.
    class Plain extends AI.Tool<Plain>()("plain", {
      description: "Nothing.",
      parameters: Schema.Struct({}),
      success: Schema.Struct({ customer: Schema.String }),
    }) {}
    Plain.make(
      // @ts-expect-error `plain` lists no middleware that provides a Customer
      Effect.fn(function* () {
        return { customer: yield* Customer };
      }),
    );
    // A process says what it acts as, and its prose may mention no more.
    // @ts-expect-error `WhoAmI` is behind `Session`, so `Guide` must declare `as: [Customer]`
    AI.Process<object>()("Guide", { description: "Help." })`Find out who you work for: ${WhoAmI}.`;
    class Desk extends AI.Process<Desk>()("Desk", {}) {}
    // @ts-expect-error `WhoAmI` is behind `Session`, so `Desk` must declare `as: [Customer]`
    Desk.toLayer({ description: "Help." })`Find out who you work for with ${WhoAmI}.`;
    class Counter extends AI.Process<Counter>()("Counter", { as: [Customer] }) {}
    Counter.toLayer({ description: "Help." })`Find out who you work for with ${WhoAmI}.`;
    expect([needsStanding, needsSession]).toEqual([true, false]);
  });
});

/** Counts each round, per customer: a usage meter. */
class Meter extends RpcMiddleware.Service<Meter, { requires: Customer }>()("Test/Meter") {}

/** A model every round on which is counted against the customer. */
class Metered extends AI.Model<Metered>()("metered", { middleware: [Session, Meter] }) {}

class Teller extends (AI.Process<Teller>()("Teller", {
  description: "Talk to a customer.",
  as: [Customer],
})`
  Answer the customer on ${Metered}.
`) {}

const ok: ReadonlyArray<Response.StreamPartEncoded> = [
  { type: "text-start", id: "t" },
  { type: "text-delta", id: "t", delta: "ok" },
  { type: "text-end", id: "t" },
  finish("stop"),
];

/** Answers every round with "ok". */
const Replies = Layer.effect(
  LanguageModel.LanguageModel,
  LanguageModel.make({
    generateText: () => Effect.succeed([]),
    streamText: () => Stream.fromIterable(ok),
  }),
);

/** One Pi storage and one store of values, kept across instances. */
const keptPi = Effect.gen(function* () {
  const kept = yield* Effect.flatMap(
    Effect.service(Pi.Storage),
    (storage) => storage.instance,
  ).pipe(Effect.provide(Pi.MemoryStorage));
  const memory = yield* kept.open("pi_");
  const values = new Map<string, string>();
  const Kept = Layer.succeed(Pi.Storage, {
    instance: Effect.succeed({
      ...kept,
      open: () => Effect.succeed(memory),
      values: {
        get: (key: string) => Effect.sync(() => values.get(key)),
        put: (key: string, value: string) => Effect.sync(() => void values.set(key, value)),
        delete: (key: string) => Effect.sync(() => void values.delete(key)),
      },
    }),
  });
  return { Kept, values };
});

describe("AI.Process on Pi: a model that fails", { tags: ["unit", "provider:pi"] }, () => {
  class Helper extends (AI.Process<Helper>()("Helper", { description: "Help." })`Help.`) {}

  /** Prompts a process whose model answers its rounds with `rounds`, then "ok". */
  const prompted = (...rounds: Array<Stream.Stream<Response.StreamPartEncoded, AiError.AiError>>) =>
    Effect.gen(function* () {
      let asked = 0;
      const Scripted = Layer.effect(
        LanguageModel.LanguageModel,
        LanguageModel.make({
          generateText: () => Effect.succeed([]),
          streamText: () => rounds[asked++] ?? Stream.fromIterable(ok),
        }),
      );
      const answer = yield* Effect.gen(function* () {
        return yield* (yield* Helper).get("a").prompt("Hello");
      }).pipe(
        Effect.provide(
          Layer.mergeAll(Pi.HarnessLive, AI.DefaultModel(Smart), RuntimeContext.phantom).pipe(
            Layer.provide(Pi.MemoryStorage),
            Layer.provideMerge(Smart.layer(Scripted)),
          ),
        ),
      );
      return { text: answer.text, asked };
    });
  const failing = (reason: AiError.AiErrorReason) =>
    Stream.fail(AiError.make({ module: "test", method: "streamText", reason }));

  it.live("is asked again when the failure may pass", () =>
    Effect.gen(function* () {
      // No status and no word Pi knows, so only Effect's `isRetryable` says to try again.
      expect(
        yield* prompted(
          failing(new AiError.InternalProviderError({ description: "upstream broke" })),
          // How a Workers AI stream that was cut off ends.
          Stream.succeed(finish("error")),
        ),
      ).toEqual({ text: "ok", asked: 3 });
    }),
  );

  it.live("is not asked again when the failure is permanent", () =>
    Effect.gen(function* () {
      expect(
        yield* prompted(failing(new AiError.AuthenticationError({ kind: "InvalidKey" }))),
      ).toEqual({ text: "", asked: 1 });
    }),
  );
});

describe("AI.Model: middleware on every round", { tags: ["unit", "local"] }, () => {
  it.effect("meters each round for whoever its session acts as, after a restart too", () =>
    Effect.gen(function* () {
      const rounds: Array<string> = [];
      const MeterLive = Layer.succeed(Meter, (effect) =>
        Effect.flatMap(Effect.service(Customer), (customer) =>
          Effect.andThen(
            Effect.sync(() => void rounds.push(customer)),
            effect,
          ),
        ),
      );
      const { Kept } = yield* keptPi;
      /** A fresh instance: nothing in memory but the storage. */
      const instance = () =>
        Layer.mergeAll(Pi.HarnessLive, AI.DefaultModel(Metered), RuntimeContext.phantom).pipe(
          Layer.provideMerge(Metered.layer(Replies).pipe(Layer.provide(MeterLive))),
          Layer.provide(Kept),
        );

      yield* Effect.gen(function* () {
        const teller = yield* Teller;
        yield* teller.start("ada", { as: Customer.context("ada") });
        expect((yield* teller.get("ada").prompt("Hello")).text).toBe("ok");
      }).pipe(Effect.provide(instance()));
      expect(rounds).toEqual(["ada"]);

      // The instance is gone; the session resumes on a new one.
      yield* Effect.gen(function* () {
        const teller = yield* Teller;
        expect((yield* teller.get("ada").prompt("Again")).text).toBe("ok");
      }).pipe(Effect.provide(instance()));
      expect(rounds).toEqual(["ada", "ada"]);
    }),
  );

  it.effect("a process started on a model it was granted acts as whoever started it", () =>
    Effect.gen(function* () {
      const rounds: Array<string> = [];
      const MeterLive = Layer.succeed(Meter, (effect) =>
        Effect.flatMap(Effect.service(Customer), (customer) =>
          Effect.andThen(
            Effect.sync(() => void rounds.push(customer)),
            effect,
          ),
        ),
      );
      class Page extends (AI.Process<Page>()("Page", { description: "Write a page." })`
        Write one page.
      `) {}
      class Book extends (AI.Process<Book>()("Book", {
        description: "Edit a book.",
        as: [Customer],
      })`
        Start a ${Page} on ${Metered} for each page.
      `) {}
      /** Starts one metered page, then answers. Without tools, it only answers. */
      const Delegates = Smart.layer(
        Layer.effect(
          LanguageModel.LanguageModel,
          LanguageModel.make({
            generateText: () => Effect.succeed([]),
            streamText: ({ prompt, tools }) =>
              (tools.some((tool) => tool.name === "start_page") &&
              !prompt.content.some((message) => message.role === "tool")
                ? Stream.make(
                    {
                      type: "tool-call",
                      id: "call-1",
                      name: "start_page",
                      params: { text: "Page 1.", session: "one", model: "metered" },
                    },
                    finish("tool-calls"),
                  )
                : Stream.fromIterable(ok)) as never,
          }),
        ),
      );
      const { Kept, values } = yield* keptPi;
      const instance = () =>
        Layer.mergeAll(Pi.HarnessLive, AI.DefaultModel(Smart), RuntimeContext.phantom).pipe(
          Layer.provideMerge(
            Layer.merge(Delegates, Metered.layer(Replies).pipe(Layer.provide(MeterLive))),
          ),
          Layer.provide(Kept),
        );
      yield* Effect.gen(function* () {
        const book = yield* Book;
        const page = yield* Page;
        yield* book.start("ada", { as: Customer.context("ada") });
        yield* book.get("ada").prompt("Begin.");
        expect((yield* page.get("one").prompt("More.")).text).toBe("ok");
        expect(rounds).toEqual(["ada", "ada"]);

        // Nobody to meter: refused before anything reaches the model.
        const metered = { model: Metered };
        expect((yield* Effect.flip(page.start("two", metered))).message).toContain("acts as");
        expect(yield* Effect.flip(page.get("two").prompt("x", metered))).toMatchObject({
          _tag: "NotStarted",
        });
        expect((yield* page.get("two").prompt("On my own model.")).text).toBe("ok");
        expect(yield* Effect.flip(page.get("two").send("x", metered))).toMatchObject({
          _tag: "HarnessError",
        });
        expect(rounds).toHaveLength(2);
      }).pipe(Effect.provide(instance()));
      yield* Effect.gen(function* () {
        yield* Book;
        const page = yield* Page;
        expect((yield* page.get("one").prompt("Again.")).text).toBe("ok");
        expect(rounds).toEqual(["ada", "ada", "ada"]);
        const identities = () => [...values.keys()].filter((key) => key.startsWith("as:")).length;
        expect(identities()).toBe(2);
        yield* page.delete("one");
        expect(identities()).toBe(1);
      }).pipe(Effect.provide(instance()));
    }),
  );
});

describe("AI.MemorySessions: a model granted to a hosted process", { tags: ["unit"] }, () => {
  it.effect("acts as whoever started it, now and on a later message", () =>
    Effect.gen(function* () {
      const rounds: Array<string> = [];
      const MeterLive = Layer.succeed(Meter, (effect) =>
        Effect.flatMap(Effect.service(Customer), (customer) =>
          Effect.andThen(
            Effect.sync(() => void rounds.push(customer)),
            effect,
          ),
        ),
      );
      // Its own prose reads nobody's identity: only the model it is granted does.
      class Leaf extends AI.Process<Leaf>()("Leaf", { as: [Customer] }) {}
      class Binder extends AI.Process<Binder>()("Binder", { as: [Customer] }) {}
      const models = Layer.merge(
        Smart.layer(Replies),
        Metered.layer(Replies).pipe(Layer.provide(MeterLive)),
      );
      const Hosted = AI.MemorySessions(
        Layer.merge(
          Leaf.toLayer({ description: "Write a page." })`Write one page.`,
          Binder.toLayer({ description: "Bind a book." })`
            Start a ${Leaf} on ${Metered} for each page.
          `,
        ).pipe(
          Layer.provide(
            Layer.mergeAll(Pi.HarnessLive, AI.DefaultModel(Smart)).pipe(
              Layer.provideMerge(models),
              Layer.provide(Pi.MemoryStorage),
            ),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const leaf = yield* Leaf;
        const ada = { as: Customer.context("ada") };
        yield* leaf.start("one", { ...ada, model: Metered });
        expect((yield* leaf.get("one").prompt("Write.")).text).toBe("ok");
        expect(rounds).toEqual(["ada"]);

        yield* leaf.start("two", ada);
        expect((yield* leaf.get("two").prompt("Write.")).text).toBe("ok");
        expect(rounds).toEqual(["ada"]);
        expect((yield* leaf.get("two").prompt("More.", { model: Metered })).text).toBe("ok");
        expect(rounds).toEqual(["ada", "ada"]);
      }).pipe(Effect.provide([Hosted, RuntimeContext.phantom]));
    }),
  );
  it.effect("is refused to a session that acts as less than what grants it", () =>
    Effect.gen(function* () {
      let rounds = 0;
      class Tenant extends Alchemy.RequestContext<Tenant>()("Test/Tenant", Schema.String) {}
      class Leaf extends AI.Process<Leaf>()("Leaf", { as: [Trace] }) {}
      class Page extends AI.Process<Page>()("Page", { as: [Customer] }) {}
      class Binder extends AI.Process<Binder>()("Binder", { as: [Customer, Tenant, Trace] }) {}
      const counted = Layer.effect(
        LanguageModel.LanguageModel,
        LanguageModel.make({
          generateText: () => Effect.die("not used"),
          streamText: () => {
            rounds++;
            return Stream.empty;
          },
        }),
      );
      const Hosted = AI.MemorySessions(
        Layer.mergeAll(
          Leaf.toLayer({ description: "Write a page." })`Write one page.`,
          Page.toLayer({ description: "Write a page." })`Write one page.`,
          Binder.toLayer({ description: "Bind a book." })`
            Start a ${Leaf} or a ${Page} on ${Metered} for each page.
          `,
        ).pipe(
          Layer.provide(
            Layer.mergeAll(Pi.HarnessLive, AI.DefaultModel(Smart)).pipe(
              Layer.provideMerge(
                Layer.merge(
                  Smart.layer(counted),
                  Metered.layer(counted).pipe(
                    Layer.provide(Layer.succeed(Meter, (effect) => effect)),
                  ),
                ),
              ),
              Layer.provide(Pi.MemoryStorage),
            ),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const leaf = yield* Leaf;
        yield* leaf.start("one", { as: Trace.context("t-1") });
        const page = yield* Page;
        yield* page.start("one", { as: Customer.context("ada") });
        for (const session of [leaf.get("one"), page.get("one")])
          expect(yield* Effect.flip(session.prompt("Write.", { model: Metered }))).toMatchObject({
            _tag: "HarnessError",
          });
        expect(rounds).toBe(0);
      }).pipe(Effect.provide([Hosted, RuntimeContext.phantom]));
    }),
  );
});

describe("AI.Process: what a process declares its sessions act as", { tags: ["unit"] }, () => {
  it.effect("needs a start, even when nothing it mentions needs it", () =>
    Effect.gen(function* () {
      class Desk extends AI.Process<Desk>()("Desk", { as: [Customer] }) {}
      const { Kept, values } = yield* keptPi;
      yield* Effect.gen(function* () {
        const desk = yield* Desk;
        const ada = desk.get("ada");
        // Following it first doesn't make a session that acts as nobody.
        expect(Option.getOrThrow(yield* Stream.runHead(ada.events()))).toMatchObject({
          type: "status",
          status: "idle",
        });
        expect(yield* Effect.flip(ada.prompt("Hello"))).toMatchObject({ _tag: "NotStarted" });
        yield* desk.start("ada", { as: Customer.context("ada") });
        expect((yield* ada.prompt("Hello")).text).toBe("ok");
        expect([...values.values()]).toEqual([JSON.stringify({ "Test/Customer": "ada" })]);
      }).pipe(
        Effect.provide(
          Desk.toLayer({ description: "Greet." })`Greet.`.pipe(
            Layer.provide(Layer.merge(Pi.HarnessLive, AI.DefaultModel(Smart))),
            Layer.provide(Layer.merge(Smart.layer(Replies), Kept)),
            Layer.merge(RuntimeContext.phantom),
          ),
        ),
      );
    }),
  );

  it.effect("is checked again on the model a session was left on", () =>
    Effect.gen(function* () {
      let rounds = 0;
      class Tenant extends Alchemy.RequestContext<Tenant>()("Test/Tenant", Schema.String) {}
      class Leaf extends AI.Process<Leaf>()("Leaf", { as: [Customer] }) {}
      class Binder extends AI.Process<Binder>()("Binder", { as: [Customer] }) {}
      class Stricter extends AI.Process<Stricter>()("Binder", { as: [Customer, Tenant] }) {}
      const { Kept } = yield* keptPi;
      const Counted = Layer.succeed(Meter, (effect) =>
        Effect.andThen(
          Effect.sync(() => rounds++),
          effect,
        ),
      );
      const instance = <S>(binder: Layer.Layer<S, never, AI.Harness | AI.DefaultModel | Leaf>) =>
        binder.pipe(
          Layer.provideMerge(Leaf.toLayer({ description: "Write a page." })`Write one page.`),
          Layer.provide(Layer.merge(Pi.HarnessLive, AI.DefaultModel(Smart))),
          Layer.provide(
            Layer.mergeAll(
              Smart.layer(Replies),
              Metered.layer(Replies).pipe(Layer.provide(Counted)),
              Kept,
            ),
          ),
          Layer.merge(RuntimeContext.phantom),
        );
      yield* Effect.gen(function* () {
        const leaf = yield* Leaf;
        yield* leaf.start("one", { as: Customer.context("ada"), model: Metered });
        yield* leaf.get("one").prompt("Write.");
        expect(rounds).toBe(1);
      }).pipe(
        Effect.provide(
          instance(
            Binder.toLayer({ description: "Bind a book." })`
              Start a ${Leaf} on ${Metered} for each page.
            ` as never,
          ),
        ),
      );
      // What grants the model acts as more after a deploy. This message names no model.
      yield* Effect.gen(function* () {
        const one = (yield* Leaf).get("one");
        yield* one.prompt("More.");
        expect(Option.getOrThrow(yield* Stream.runHead(one.events()))).toMatchObject({
          stopReason: "error",
          error: expect.stringContaining("started without all"),
        });
        expect(rounds).toBe(1);
      }).pipe(
        Effect.provide(
          instance(
            Stricter.toLayer({ description: "Bind a book." })`
              Start a ${Leaf} on ${Metered} for each page.
            ` as never,
          ),
        ),
      );
      // Nothing grants the session its model any more, though the harness still has it.
      yield* Effect.gen(function* () {
        const one = (yield* Leaf).get("one");
        yield* one.prompt("Again.");
        expect(Option.getOrThrow(yield* Stream.runHead(one.events()))).toMatchObject({
          stopReason: "error",
        });
        expect(rounds).toBe(1);
      }).pipe(
        Effect.provide(
          instance(Binder.toLayer({ description: "Bind a book." })`Bind on ${Metered}.` as never),
        ),
      );
    }),
  );

  it.effect("is checked against a guarded default model, which it has to mention", () =>
    Effect.gen(function* () {
      class Desk extends AI.Process<Desk>()("Desk", { as: [Trace] }) {}
      const built = yield* Layer.build(
        Desk.toLayer({ description: "Greet." })`Greet.`.pipe(
          Layer.provide(Layer.merge(Pi.HarnessLive, AI.DefaultModel(Metered))),
          Layer.provide(
            Layer.merge(
              Metered.layer(Replies).pipe(Layer.provide(Layer.succeed(Meter, (effect) => effect))),
              Pi.MemoryStorage,
            ),
          ),
        ),
      ).pipe(Effect.scoped, Effect.exit);
      expect(String(built)).toContain("Mention it in the prose of Desk");
      // Mentioned, the model is checked against `as`.
      // @ts-expect-error `Metered` needs a `Customer`, so `Desk` must declare `as: [Customer]`
      Desk.toLayer({ description: "Greet." })`Greet on ${Metered}.`;
    }),
  );
});

/** What `deleting` must leave, on any storage. */
const expectDeleted = (report: Effect.Success<ReturnType<typeof deleting>>) => {
  /** Only the session nobody deleted is stored. */
  const only = { KEPT: true, GONE: false, BUSY: false, AGAIN: false, LATE: false };
  expect(report.before).toEqual({ KEPT: true, GONE: true, BUSY: false, AGAIN: false, LATE: false });
  // The deleted session's messages are nowhere in the storage; the other's still are.
  expect(report.after).toEqual(only);
  expect(report.history).toBe(0);
  expect(report.status).toBe("idle");
  // Deleted while its model was a minute from answering: stopped, not waited for.
  expect(report.busy.was).toBe("working");
  expect(report.busy.millis).toBeLessThan(30_000);
  expect(report.busy.held).toEqual(only);
  // A message that arrived while a delete ran left nothing a delete does not reach.
  expect(report.raced).toEqual(only);
  // The key starts over, with only what it was sent since.
  expect(report.again.held).toEqual({ ...only, AGAIN: true });
  expect(report.again.texts).toHaveLength(2);
  expect(report.again.texts[0]).toContain("MARKER-AGAIN");
};

describe("AI.Process on Pi: deleting a session", { tags: ["unit", "provider:pi"] }, () => {
  it.live(
    "removes its transcript from memory storage",
    () =>
      Effect.suspend(() => {
        // Pi's storage as the harness opened it, so the case reads what it holds.
        const opened: Array<{ readonly state: unknown }> = [];
        const Watched = Layer.effect(
          Pi.Storage,
          Effect.map(Effect.service(Pi.Storage), (real) => ({
            instance: Effect.map(real.instance, (instance) => ({
              ...instance,
              open: (prefix: string) =>
                Effect.tap(instance.open(prefix), (storage) =>
                  Effect.sync(() => void opened.push(storage as never)),
                ),
            })),
          })),
        ).pipe(Layer.provide(Pi.MemoryStorage));
        const read = Effect.sync(() =>
          JSON.stringify(opened[0]!.state, (_, value) =>
            value instanceof Map ? [...value] : value,
          ),
        );
        return Effect.map(deleting(Watched, read), expectDeleted);
      }),
    { timeout: 60_000 },
  );

  it.live(
    "removes its transcript from a SQLite file, opened with bun:sqlite on Bun",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "pi-sqlite-file-bun-" });
        const file = path.join(dir, "notes.sqlite");
        // Every row of every table in the file, read on a connection of its own.
        const read = Effect.promise(async () => {
          const { Database } = await import("bun:sqlite");
          const database = new Database(file, { readonly: true });
          const tables = database
            .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'")
            .all();
          const rows = tables.map(({ name }) => [
            name,
            database.query(`SELECT * FROM "${name}"`).all(),
          ]);
          database.close();
          return JSON.stringify(rows);
        });
        expectDeleted(yield* deleting(Pi.SqliteFileStorage(file), read));
        // Pi's own tables, which the harness made and read back through the same connection.
        expect(yield* read).toContain("pi_conversations");
      }).pipe(Effect.scoped, Effect.provide(PlatformServices)),
    { timeout: 60_000 },
  );

  it.live(
    "removes its transcript from a SQLite file, opened with node:sqlite on Node.js",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "pi-sqlite-file-" });
        // The same case in a Node.js process, which prints what it left.
        const handle = yield* ChildProcess.make(
          "node",
          [
            "--experimental-transform-types",
            "--no-warnings",
            path.join(import.meta.dirname, "fixtures", "PiSqliteFile.ts"),
            path.join(dir, "notes.sqlite"),
          ],
          { extendEnv: true, stdin: "ignore", stdout: "pipe", stderr: "pipe" },
        );
        const text = (stream: typeof handle.stdout) =>
          stream.pipe(
            Stream.decodeText,
            Stream.runCollect,
            Effect.map((chunks) => Array.from(chunks).join("")),
          );
        const [printed, errors, code] = yield* Effect.all(
          [text(handle.stdout), text(handle.stderr), handle.exitCode],
          { concurrency: 3 },
        );
        expect({ code: Number(code), errors }).toEqual({ code: 0, errors: "" });
        expectDeleted(JSON.parse(printed.trim().split("\n").at(-1)!));
      }).pipe(Effect.scoped, Effect.provide(PlatformServices)),
    { timeout: 120_000 },
  );
});

describe("Pi.SqliteFileStorage", { tags: ["unit", "provider:pi"] }, () => {
  it.live(
    "a file Pi 1.5.0 wrote keeps its conversations and finishes its runs",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const file = path.join(yield* fs.makeTempDirectoryScoped(), "store.sqlite");
        yield* Effect.promise(async () => {
          const { Database } = await import("bun:sqlite");
          const database = new Database(file, { create: true });
          for (const statement of schema) database.run(statement);
          for (const { table, columns, values } of rows) {
            database.run(
              `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
              [...values],
            );
          }
          database.close();
        });
        // Opened twice: the second time there is nothing left to migrate.
        expect(yield* upgraded(Pi.SqliteFileStorage(file))).toMatchObject(UPGRADED);
        const again = yield* upgraded(Pi.SqliteFileStorage(file));
        expect(again.math.submission).toBe(UPGRADED.math.submission);
        expect(again.calling.messages).toEqual(UPGRADED.calling.messages);
      }).pipe(Effect.scoped, Effect.provide(PlatformServices)),
    { timeout: 60_000 },
  );
});
