import {
  HarnessError,
  makeHarness,
  memoryValues,
  type Engine,
  type EngineSession,
  type Harness as AiHarness,
  type QueuedMessage,
  type SendOptions,
  type SessionEntry,
  type SessionEvent,
  type SessionItem,
  type SessionLive,
  type SessionState,
} from "@alchemy.run/ai/Harness";
import type { AnyModel } from "@alchemy.run/ai/Model";
import type {
  ConversationView,
  EntryId,
  EntryRecord,
  LiveState,
  SubmissionId,
} from "@earendil-works/pi-durable";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type { ConversationNotFound, NotOnHarness, PiError } from "./Errors.ts";
import { Harness, type Conversation, type Enabled, type Listed } from "./Harness.ts";
import { Storage } from "./Storage.ts";

const failed = (error: PiError | NotOnHarness | ConversationNotFound) =>
  new HarnessError({
    message:
      error._tag === "NotOnHarness"
        ? `The ${error.kind} ${error.missing} is not one this process mentions.`
        : error._tag === "ConversationNotFound"
          ? `There is no session named ${error.conversationName}.`
          : error.message,
    cause: error,
  });

/** The text of a message's content: a string, or its text parts. */
const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .flatMap((part: { readonly type?: string; readonly text?: string }) =>
            part.type === "text" && part.text !== undefined ? [part.text] : [],
          )
          .join("")
      : "";

/** What an entry adds to the transcript. An entry the model does not read adds nothing. */
const itemsOf = (entry: EntryRecord): ReadonlyArray<SessionEntry> =>
  (entry.model ?? [])
    .flatMap((message): ReadonlyArray<SessionItem> => {
      if (message.role === "user") return [{ type: "user", text: textOf(message.content) }];
      if (message.role === "assistant") {
        return [
          {
            type: "assistant",
            text: textOf(message.content),
            toolCalls: message.content.flatMap((part) =>
              part.type === "toolCall"
                ? [{ id: part.id, name: part.name, input: part.arguments }]
                : [],
            ),
          },
        ];
      }
      if (message.role === "toolResult") {
        return [
          {
            type: "tool",
            callId: message.toolCallId,
            name: message.toolName,
            output: textOf(message.content),
            isError: message.isError === true,
          },
        ];
      }
      return [];
    })
    .map((item) => ({ seq: entry.id, item }));

/** Nothing in flight. */
const NOTHING: SessionLive = { text: "", tools: [] };

/** The text of one kind of part of a partial answer. */
const partsOf = (content: ReadonlyArray<{ readonly type: string }>, type: string, field: string) =>
  content
    .flatMap((part) => {
      const text = part.type === type ? (part as Record<string, unknown>)[field] : undefined;
      return typeof text === "string" ? [text] : [];
    })
    .join("");

/**
 * What a conversation has not stored yet, from Pi's `pi.live` document: the
 * partial answer Pi commits as the model writes it, the tool calls of the
 * current round, and the calls those tools made themselves.
 */
const liveOf = (view: ConversationView): SessionLive => {
  const live = view.docs["pi.live"] as LiveState | undefined;
  if (live === undefined) return NOTHING;
  // A call of the round has its arguments in the answer that made it, not in its slot.
  const made = new Map<string, unknown>();
  for (const entry of view.entries) {
    for (const message of entry.model ?? []) {
      if (message.role !== "assistant") continue;
      for (const part of message.content) {
        if (part.type === "toolCall") made.set(part.id, part.arguments);
      }
    }
  }
  const content = (live.generation?.message?.content ?? []) as ReadonlyArray<{
    readonly type: string;
    readonly id?: string;
    readonly name?: string;
    readonly arguments?: unknown;
  }>;
  const reasoning = partsOf(content, "thinking", "thinking");
  const slots = live.tools ?? [];
  // A call the model is still writing is not a slot yet: its round has not started.
  const asked = content.flatMap((part): SessionLive["tools"] =>
    part.type === "toolCall" && part.id !== undefined && part.name !== undefined
      ? [{ callId: part.id, name: part.name, status: "pending", input: part.arguments }]
      : [],
  );
  return {
    text: partsOf(content, "text", "text"),
    ...(reasoning === "" ? {} : { reasoning }),
    tools: [
      ...asked.filter((call) => !slots.some((slot) => slot.callId === call.callId)),
      // A slot with an entry is stored: it is a `tool` item already.
      ...slots
        .filter((slot) => slot.entry === undefined)
        .map((slot) => ({
          callId: slot.callId,
          name: slot.name,
          status: statusOfSlot(slot.status),
          ...(made.has(slot.callId) ? { input: made.get(slot.callId) } : {}),
          ...(slot.output === undefined ? {} : { output: slot.output }),
        })),
      // A nested call is never stored: Pi keeps it until the call that made it settles.
      ...(live.nestedTools ?? []).map((slot) => ({
        callId: slot.callId,
        name: slot.name,
        status: statusOfSlot(slot.status),
        input: slot.arguments,
        ...(slot.output === undefined ? {} : { output: slot.output }),
        parent: slot.parentCallId,
        ...(slot.summary === undefined ? {} : { isError: slot.summary.isError }),
      })),
    ],
  };
};

/**
 * A slot's status as a session reports it. Pi parks a call on an approval,
 * a timer or a child task under names of its own: all of them are `waiting`.
 */
const statusOfSlot = (status: string): SessionLive["tools"][number]["status"] =>
  status === "pending" || status === "running" || status === "done" ? status : "waiting";

const inFlight = (live: SessionLive) =>
  live.text !== "" || live.reasoning !== undefined || live.tools.length > 0;

/** Whether a conversation is working, and what waits in its inbox. */
const statusOf = (view: ConversationView): Extract<SessionEvent, { type: "status" }> => {
  const live = view.docs["pi.live"] as { readonly run?: unknown } | undefined;
  const inbox = view.docs["pi.inbox"] as
    | {
        readonly items?: ReadonlyArray<{
          readonly id: number;
          readonly mode: string;
          readonly content?: unknown;
        }>;
      }
    | undefined;
  return {
    type: "status",
    status: live?.run === undefined ? "idle" : "working",
    queued: (inbox?.items ?? []).flatMap((item): ReadonlyArray<QueuedMessage> =>
      item.mode === "write"
        ? []
        : [
            {
              id: String(item.id),
              text: textOf(item.content),
              delivery: item.mode === "steer" ? "steer" : "queue",
            },
          ],
    ),
  };
};

/**
 * Runs processes on Pi: provides `AI.Harness`. Pi runs in the instance
 * that hosts the processes, on its `Pi.Storage`; each session of a process
 * is one Pi conversation.
 *
 * **Example:** Processes on Pi in a Durable Object
 * ```typescript
 * export const Live = EngineerLive.pipe(
 *   Layer.provide(
 *     Layer.mergeAll(
 *       Pi.HarnessLive,
 *       PiCloudflare.DurableObjectStorage,
 *       Pi.CodingTools,
 *       AI.DefaultModel(Smart),
 *       SmartLive,
 *     ),
 *   ),
 * );
 * ```
 *
 * @layer
 * @provides AI.Harness
 */
export const HarnessLive: Layer.Layer<AiHarness, never, Storage> = makeHarness<Storage>(
  "pi",
  (options) =>
    Effect.map(
      Effect.all([
        Harness({
          models: options.models as ReadonlyArray<AnyModel>,
          tools: options.tools as ReadonlyArray<Listed>,
          grants: options.grants,
        }),
        Effect.flatMap(Storage, (storage) => storage.instance),
      ]),
      ([harness, storage]): Engine => ({
        values: storage.values ?? memoryValues(),
        toolName: (tool) => (tool as { readonly toolName: string }).toolName,
        session: (name, session): EngineSession => {
          const found = harness.conversationByName(name).pipe(
            Effect.map((conversation): Conversation | undefined => conversation),
            Effect.catchTag("ConversationNotFound", () => Effect.succeed(undefined)),
            Effect.mapError(failed),
          );
          const settings = {
            tools: session.tools as ReadonlyArray<Enabled>,
            instructions: session.instructions,
          };
          /** The conversation, made on its first message and kept in step with the process's prose. */
          const conversationFor = (sent: SendOptions | undefined) =>
            Effect.flatMap(found, (conversation) =>
              conversation === undefined
                ? harness
                    .createConversation({
                      name,
                      ...settings,
                      model: sent?.model ?? session.model,
                    })
                    .pipe(Effect.mapError(failed))
                : conversation
                    .configure({
                      ...settings,
                      ...(sent?.model === undefined ? {} : { model: sent.model }),
                    })
                    .pipe(Effect.mapError(failed), Effect.as(conversation)),
            );
          const submit = (
            text: string,
            sent: SendOptions | undefined,
            whenBusy: "followUp" | "steer" = "followUp",
          ) =>
            Effect.flatMap(conversationFor(sent), (conversation) =>
              conversation
                .submit({
                  type: "input",
                  content: text,
                  whenBusy,
                  ...(sent?.requestId === undefined ? {} : { requestId: sent.requestId }),
                })
                .pipe(
                  Effect.mapError(failed),
                  Effect.map((submission) => ({ conversation, submission })),
                ),
            );
          const whenStarted = <A>(
            use: (conversation: Conversation) => Effect.Effect<A, PiError, any>,
            otherwise: A,
          ) =>
            Effect.flatMap(found, (conversation) =>
              conversation === undefined
                ? Effect.succeed(otherwise)
                : Effect.mapError(use(conversation), failed),
            );
          return {
            exists: Effect.map(found, (conversation) => conversation !== undefined),
            // A tool call carries the conversation's id.
            open: (opened) =>
              Effect.map(conversationFor(opened), (conversation) => String(conversation.id)),
            send: (text, sent) => Effect.asVoid(submit(text, sent)),
            steer: (text, sent) => Effect.asVoid(submit(text, sent, "steer")),
            withdraw: (id) =>
              whenStarted(
                (conversation) => conversation.withdraw(Number(id) as SubmissionId),
                undefined,
              ),
            prompt: (text, sent) =>
              Effect.gen(function* () {
                const { conversation, submission } = yield* submit(text, sent);
                yield* Effect.mapError(submission.wait, failed);
                const { messages } = yield* Effect.mapError(conversation.context, failed);
                const answer = messages.findLast((message) => message.role === "assistant");
                return {
                  text:
                    answer?.role === "assistant"
                      ? answer.content
                          .flatMap((part) => (part.type === "text" ? [part.text] : []))
                          .join("")
                      : "",
                };
              }),
            // Pi's abort also withdraws what is queued.
            interrupt: whenStarted((conversation) => conversation.abort(), undefined),
            events: (options) =>
              Stream.unwrap(
                Effect.map(found, (conversation) => {
                  if (conversation === undefined) {
                    return Stream.make<[SessionEvent, SessionEvent]>(
                      { type: "status", status: "idle", queued: [] },
                      { type: "live", ...NOTHING },
                    );
                  }
                  let seen = options?.after ?? 0;
                  let last = "";
                  // The first one is reported even when nothing is in flight.
                  let lastLive = "";
                  return conversation.watch({ from: (seen + 1) as EntryId }).pipe(
                    Stream.mapEffect((view) =>
                      Effect.gen(function* () {
                        const events: Array<SessionEvent> = [];
                        const status = statusOf(view);
                        const key = JSON.stringify(status);
                        // The first event is the status. After that a change of status
                        // follows the items stored with it, so `idle` comes after the answer.
                        const changed = key !== last;
                        const first = last === "";
                        if (first) events.push(status);
                        last = key;
                        // A window that starts past what the reader has is filled from storage.
                        while (view.before !== undefined && view.before > seen) {
                          const page = yield* conversation.entries({
                            after: seen as EntryId,
                            before: (view.before + 1) as EntryId,
                            limit: 100,
                          });
                          if (page.length === 0) break;
                          for (const entry of page) {
                            for (const item of itemsOf(entry))
                              events.push({ type: "item", ...item });
                            seen = entry.id;
                          }
                        }
                        for (const entry of view.entries) {
                          if (entry.id <= seen) continue;
                          for (const item of itemsOf(entry)) events.push({ type: "item", ...item });
                          seen = entry.id;
                        }
                        // What is in flight follows the items stored with it, so an
                        // answer is never shown twice: its item, then nothing live.
                        const live = liveOf(view);
                        const liveKey = JSON.stringify(live);
                        if (liveKey !== lastLive) events.push({ type: "live", ...live });
                        lastLive = liveKey;
                        if (changed && !first) events.push(status);
                        return events;
                      }),
                    ),
                    Stream.flatMap((events) => Stream.fromIterable(events)),
                    Stream.mapError(failed),
                  );
                }),
              ),
            state: whenStarted(
              (conversation): Effect.Effect<SessionState, PiError, any> =>
                Stream.runHead(conversation.watch({ min: 1 })).pipe(
                  Effect.map((head): SessionState => {
                    if (head._tag === "None") return { status: "idle", queued: [] };
                    const { status, queued } = statusOf(head.value);
                    const live = liveOf(head.value);
                    return { status, queued, ...(inFlight(live) ? { live } : {}) };
                  }),
                ),
              { status: "idle", queued: [] },
            ),
            history: (options) =>
              whenStarted(
                (conversation) =>
                  Effect.gen(function* () {
                    const take = options?.take ?? 50;
                    const descending = options?.order === "desc";
                    const entries = yield* conversation.entries({
                      limit: take,
                      order: descending ? "descending" : "ascending",
                      ...(options?.after === undefined
                        ? {}
                        : descending
                          ? { before: options.after as EntryId }
                          : { after: options.after as EntryId }),
                    });
                    const lastEntry = entries.at(-1);
                    return {
                      items: entries.flatMap(itemsOf),
                      ...(entries.length === take && lastEntry !== undefined
                        ? { next: lastEntry.id as number }
                        : {}),
                    };
                  }),
                { items: [] },
              ),
            delete: Effect.mapError(harness.deleteConversation(name), failed),
          };
        },
      }),
    ),
);
