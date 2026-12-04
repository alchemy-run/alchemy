import * as AI from "@alchemy.run/ai";
import * as Host from "@alchemy.run/ai/Host";
import * as Domain from "@alchemy.run/domain";
import { InMemory } from "@alchemy.run/domain/InMemory";
import { describe, expect, it } from "@alchemy.run/test";
import {
  CapabilityGraph,
  makeCapabilityGraph,
  observeLayerBuilds,
  observeLookups,
} from "alchemy/CapabilityGraph";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { LanguageModel } from "effect/ai";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { recording } from "./fixtures/recording.ts";

// ---------------------------------------------------------------- a desk of tickets

class TicketOpened extends Domain.Event("TicketOpened", { subject: Schema.String }) {}
class TicketClosed extends Domain.Event("TicketClosed", { by: Schema.String }) {}

class OpenTicket extends Domain.Command("OpenTicket", {
  input: { ticketId: Schema.String, subject: Schema.String },
  events: [TicketOpened],
  rejects: [],
}) {}

class CloseTicket extends Domain.Command(
  "CloseTicket",
  { input: { ticketId: Schema.String, by: Schema.String }, events: [TicketClosed], rejects: [] },
  { description: "Close the ticket." },
) {}

class Ticket extends Domain.Aggregate("Ticket", {
  id: Schema.String,
  state: Schema.Struct({ open: Schema.Boolean }),
  initial: { open: false },
  commands: [OpenTicket, CloseTicket],
  keyOf: (command) => command.ticketId,
  decide: {
    OpenTicket: (_, command) => [new TicketOpened({ subject: command.subject })],
    CloseTicket: (_, command) => [new TicketClosed({ by: command.by })],
  },
  evolve: {
    TicketOpened: () => ({ open: true }),
    TicketClosed: () => ({ open: false }),
  },
}) {}

/** Looks after one ticket. */
class Helper extends AI.Process<Helper>()("Helper", {}) {}

/** An opened ticket is handed to its Helper session. */
class Handover extends Domain.Policy("Handover", { from: Ticket, on: [TicketOpened] }) {}

const HandoverLive = Handover.toLayer(
  Effect.gen(function* () {
    const helper = yield* Helper;
    return Effect.fn(function* ({ source, event }) {
      yield* Match.valueTags(event, {
        TicketOpened: ({ subject }) => helper.get(source.id).send(subject, { requestId: "start" }),
      }).pipe(Effect.orDie);
    });
  }),
);

class Desk extends Domain.Model("Desk", {
  aggregates: [Ticket],
  policies: [Handover],
}) {}

/**
 * A Helper played by code: it closes its ticket, and says so. Told
 * `slowly`, it first shows `Closing` for a while.
 */
const HelperPlayed = AI.scripted(
  Helper,
  Effect.gen(function* () {
    const tickets = yield* Ticket;
    return Effect.fn(function* ({ key, text, say }: AI.Turn) {
      if (text === "slowly") {
        yield* say("Closing");
        yield* Effect.sleep("2500 millis");
      }
      yield* tickets.send(new CloseTicket({ ticketId: key, by: "helper" }));
      return "Closed.";
    }, Effect.orDie);
  }),
);

/**
 * The desk in memory, with `helper` hosted beside it. The desk's policy
 * needs a Helper, and the Helper needs the desk.
 */
const deskWith = <E, R>(helper: Layer.Layer<Helper, E, R>) => {
  const DeskLive = Desk.layer(HandoverLive).pipe(Layer.provide(InMemory));
  const HelperHosted = AI.MemorySessions(helper.pipe(Layer.provide(DeskLive)));
  return DeskLive.pipe(Layer.provideMerge(HelperHosted));
};

describe("AI: a process hosted beside a model", { tags: ["unit", "local"] }, () => {
  it.live("a model's policy reaches a session, and the session's command reaches the model", () =>
    Effect.gen(function* () {
      const tickets = yield* Ticket;
      const helper = yield* Helper;
      yield* tickets.send(new OpenTicket({ ticketId: "t-1", subject: "The printer is on fire" }));

      // The policy sent the subject to the ticket's session, which closed the ticket.
      const settled = yield* helper
        .get("t-1")
        .history()
        .pipe(
          Effect.repeat({
            schedule: Schedule.spaced("10 millis"),
            until: (page) => page.items.length === 2,
            times: 200,
          }),
        );
      expect(settled.items.map(({ item }) => (item.type === "tool" ? "" : item.text))).toEqual([
        "The printer is on fire",
        "Closed.",
      ]);
      expect(yield* tickets.get(Ticket.ref("t-1"))).toEqual({ open: false });
    }).pipe(Effect.provide(deskWith(HelperPlayed)), Effect.provide(RuntimeContext.phantom)),
  );

  it.effect("a client holds a session by its key, and waits for its answer", () =>
    Effect.gen(function* () {
      const helper = yield* Helper;
      const reply = yield* helper.get("t-2").prompt("Hello?");
      expect(reply.text).toBe("Closed.");

      // Each key is a session of its own.
      expect((yield* helper.get("t-2").history()).items).toHaveLength(2);
      expect((yield* helper.get("t-3").history()).items).toHaveLength(0);
      // Where each stands is read from outside it too.
      // One answered, and says so; the other has had no turn.
      expect(yield* helper.get("t-2").status).toEqual({
        status: "idle",
        queued: [],
        stopReason: "end_turn",
      });
      expect(yield* helper.get("t-3").status).toEqual({ status: "idle", queued: [] });
    }).pipe(Effect.provide(deskWith(HelperPlayed)), Effect.provide(RuntimeContext.phantom)),
  );

  it.live(
    "a client follows a session's events from outside its instance, with what is in flight",
    () =>
      Effect.gen(function* () {
        const helper = yield* Helper;
        const session = helper.get("t-4");
        let worked = false;
        const following = yield* session.events().pipe(
          Stream.takeUntil((event) => {
            if (event.type !== "status") return false;
            if (event.status === "working") worked = true;
            return worked && event.status === "idle";
          }),
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* Effect.sleep("100 millis");
        yield* Effect.forkChild(session.send("slowly"));

        // Where it stands says what it has not stored yet, while it works.
        const working = yield* session.status.pipe(
          Effect.repeat({
            schedule: Schedule.spaced("50 millis"),
            until: (state) => state.live !== undefined,
            times: 40,
          }),
        );
        expect(working).toEqual({
          status: "working",
          queued: [],
          live: { text: "Closing", tools: [] },
        });
        expect((yield* session.history()).items.map(({ item }) => item.type)).toEqual(["user"]);

        expect(Array.from(yield* Fiber.join(following))).toEqual([
          { type: "status", status: "idle", queued: [] },
          // Nothing is in flight as the reader arrives: it is told so.
          { type: "live", text: "", tools: [] },
          { type: "item", seq: 1, item: { type: "user", text: "slowly" } },
          { type: "live", text: "Closing", tools: [] },
          { type: "status", status: "working", queued: [] },
          // The answer is stored, then nothing is in flight, then it is idle.
          { type: "item", seq: 2, item: { type: "assistant", text: "Closed.", toolCalls: [] } },
          { type: "live", text: "", tools: [] },
          { type: "status", status: "idle", queued: [], stopReason: "end_turn" },
        ]);
        expect(yield* session.status).toEqual({
          status: "idle",
          queued: [],
          stopReason: "end_turn",
        });

        // Reading on from an item skips what came before it.
        const after = yield* session.events({ after: 1 }).pipe(Stream.take(2), Stream.runCollect);
        expect(Array.from(after)).toEqual([
          { type: "status", status: "idle", queued: [], stopReason: "end_turn" },
          { type: "item", seq: 2, item: { type: "assistant", text: "Closed.", toolCalls: [] } },
        ]);
      }).pipe(Effect.provide(deskWith(HelperPlayed)), Effect.provide(RuntimeContext.phantom)),
  );

  it.effect("a session hosted in memory has no object to hold a socket", () =>
    Effect.gen(function* () {
      const helper = yield* Helper;
      const response = yield* helper
        .get("t-5")
        .serve(
          HttpServerRequest.fromWeb(
            new Request("http://desk/sessions/t-5", { headers: { upgrade: "websocket" } }),
          ),
        )
        .pipe(Effect.scoped);
      expect(response.status).toBe(501);
    }).pipe(Effect.provide(deskWith(HelperPlayed)), Effect.provide(RuntimeContext.phantom)),
  );

  it.effect("a client deletes a session in its instance, and the key is empty again", () =>
    Effect.gen(function* () {
      const helper = yield* Helper;
      yield* helper.get("t-6").prompt("Hello?");
      yield* helper.get("t-7").prompt("Hello?");
      expect((yield* helper.get("t-6").history()).items).toHaveLength(2);

      yield* helper.delete("t-6");
      // What the instance stored for the key is gone; another key keeps its own.
      expect(yield* helper.get("t-6").history()).toEqual({ items: [] });
      expect(yield* helper.get("t-6").status).toEqual({ status: "idle", queued: [] });
      expect((yield* helper.get("t-7").history()).items).toHaveLength(2);

      // Deleting it again does nothing, and the key starts over.
      yield* helper.delete("t-6");
      yield* helper.get("t-6").prompt("Again?");
      expect(
        (yield* helper.get("t-6").history()).items.map(({ item }) =>
          item.type === "tool" ? "" : item.text,
        ),
      ).toEqual(["Again?", "Closed."]);
    }).pipe(Effect.provide(deskWith(HelperPlayed)), Effect.provide(RuntimeContext.phantom)),
  );

  it.effect("a session's own tools reach the model its prose mentions", () =>
    Effect.suspend(() => {
      class Smart extends AI.Model<Smart>()("smart") {}
      const harness = recording();
      // The prose mentions a command of the model.
      const HelperLive = Helper.toLayer({ description: "Close one ticket." })`
        Close your ticket with ${Desk.CloseTicket}.
      `.pipe(
        Layer.provide(
          Layer.mergeAll(harness.layer, AI.DefaultModel(Smart)).pipe(
            Layer.provideMerge(
              Smart.layer(Layer.succeed(LanguageModel.LanguageModel, undefined as never)),
            ),
          ),
        ),
      );
      return Effect.gen(function* () {
        const helper = yield* Helper;
        const tickets = yield* Ticket;
        yield* tickets.send(new OpenTicket({ ticketId: "t-4", subject: "Stuck" }));
        // The policy's message reaches the harness inside the session's instance.
        yield* helper.get("t-4").send("Close it.");
        expect(harness.sessions.get("Helper/t-4")?.tools).toEqual(["Desk_CloseTicket_send"]);

        // The tool the mention gave is called there, and its command lands on the model.
        const sent = yield* harness.call(
          "Desk_CloseTicket_send",
          { input: { ticketId: "t-4", by: "helper" } },
          "call-1",
          "Helper/t-4",
        );
        expect(sent).toMatchObject({ isError: false });
        expect(yield* tickets.get(Ticket.ref("t-4"))).toEqual({ open: false });
      }).pipe(Effect.provide(deskWith(HelperLive)), Effect.provide(RuntimeContext.phantom));
    }),
  );

  it.effect(
    "a plan lists a hosted process under what holds its instances, used by the policy that holds it",
    () =>
      Effect.suspend(() => {
        class Smart extends AI.Model<Smart>()("smart") {}
        const HelperLive = Helper.toLayer({ description: "Close one ticket." })`
        Close your ticket with ${Desk.CloseTicket}.
      `.pipe(
          Layer.provide(
            Layer.mergeAll(recording().layer, AI.DefaultModel(Smart)).pipe(
              Layer.provideMerge(
                Smart.layer(Layer.succeed(LanguageModel.LanguageModel, undefined as never)),
              ),
            ),
          ),
        );
        // Hosted apart, the way a Durable Object holds a process's sessions.
        const DeskLive = Desk.layer(HandoverLive).pipe(Layer.provide(InMemory));
        const HelperHosted = Host.make(HelperLive.pipe(Layer.provide(DeskLive)), (name) =>
          Effect.succeed({
            binding: `${name}Process`,
            call: () => Effect.die(new Error("a plan calls no session")),
          }),
        );
        const graph = makeCapabilityGraph();
        return Effect.gen(function* () {
          yield* Helper;
          const terms = graph.describe();
          expect(terms.find((term) => term.id === "Process:Helper")?.host).toBe("HelperProcess");
          // The policy holds a client to the process: it uses the process, and binds nothing itself.
          expect(terms.find((term) => term.id === "Policy:Handover")).toEqual({
            id: "Policy:Handover",
            kind: "Policy",
            name: "Handover",
            bindings: [],
            references: [{ relation: "uses", to: "Process:Helper" }],
          });
        }).pipe(
          Effect.provide(DeskLive.pipe(Layer.provideMerge(HelperHosted))),
          Effect.provide(RuntimeContext.phantom),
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
});
