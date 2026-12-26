import * as AI from "@alchemy.run/ai";
import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Pi from "@alchemy.run/pi";
import * as PiCloudflare from "@alchemy.run/pi/Cloudflare";
import { Telemetry } from "effect/ai";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Guard, Phases, Publish, ReviseTools } from "./extensions.ts";
import { Gateway } from "./infra.ts";
import { Fast } from "./models.ts";
import {
  Add,
  AddLive,
  Advance,
  codemodePrograms,
  GlobLive,
  Phase,
  promptSection,
  SaveNote,
  Withdraw,
  WithdrawLive,
} from "./tools.ts";
import { rows, schema } from "./upgrade.ts";

const ModelsLive = AICloudflare.Model(Fast, {
  gateway: Gateway,
  model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  parameters: { temperature: 0, maxTokens: 1024 },
});

const HarnessLive = Layer.mergeAll(
  ModelsLive,
  AddLive,
  WithdrawLive,
  GlobLive,
  AI.CodeModeAsync.pipe(Layer.provide(AICloudflare.EvalQuickJS())),
  PiCloudflare.DurableObjectStorage,
  Cloudflare.KV.ReadWriteNamespaceBinding,
);

/** The tools a program may call. */
const Programs = AI.CodeMode(Add, Withdraw);

export default class PiSession extends Cloudflare.DurableObject<PiSession>()(
  "PiSession",
  Effect.gen(function* () {
    // A tool whose handler dies: a bug, or a binding the tool may not use.
    const Explode = AI.Tool(
      "explode",
      {
        description: "Set off the charge. Call it when asked to.",
        parameters: Schema.Struct({}),
        success: Schema.Void,
      },
      () => Effect.die(new Error("the charge was wet")),
    );

    let offered: Array<{ name: string; description?: string | undefined }> = [];
    const harness = yield* Pi.Harness({
      models: [Fast],
      // `add` and `withdraw` are offered both ways: as direct calls, and from programs.
      tools: [Add, SaveNote, Withdraw, AI.Glob, Explode, Advance, Programs],
      extensions: [Guard, Phases, ReviseTools, Publish],
    }).pipe(
      Effect.provideService(Telemetry.CurrentSpanTransformer, ({ tools }) => {
        offered = tools.map(({ name, description }) => ({ name, description }));
      }),
    );

    return Effect.gen(function* () {
      const state = yield* Cloudflare.DurableObjectState;
      return {
        // Admit an input without waiting for its answer.
        start: Effect.fn(function* (name: string, text: string, requestId: string) {
          const conversation = yield* harness.conversationByName(name);
          const submission = yield* conversation.submit({
            type: "input",
            content: text,
            requestId,
          });
          return submission.id;
        }),
        /** Fill this object, which nothing has used yet, with the store Pi 1.5.0 wrote. */
        restore: () =>
          Effect.gen(function* () {
            for (const statement of schema) yield* state.storage.sql.exec(statement);
            for (const { table, columns, values } of rows) {
              yield* state.storage.sql.exec(
                `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
                ...values,
              );
            }
          }),
        // Kill this instance; the next call or the alarm builds a fresh one.
        crash: () => state.abort("crash"),
        /** The conversation's phase, read from outside it. */
        phase: Effect.fn(function* (name: string) {
          const conversation = yield* harness.conversationByName(name);
          return yield* conversation.state(Phase);
        }),
        /** Move the conversation to a phase, from outside it. */
        setPhase: Effect.fn(function* (name: string, phase: "research" | "draft" | "publish") {
          const conversation = yield* harness.conversationByName(name);
          yield* conversation.state(Phase).set({ phase });
        }),
        /** Branch the conversation at its newest entry, under another name. */
        fork: Effect.fn(function* (name: string, as: string) {
          const conversation = yield* harness.conversationByName(name);
          const [newest] = yield* conversation.entries({ limit: 1, order: "descending" });
          yield* conversation.fork(newest!.id, { name: as });
        }),
        // Whether the newest message is an answer (an assistant message with text).
        answered: Effect.fn(function* (name: string) {
          const conversation = yield* harness.conversationByName(name);
          const { messages } = yield* conversation.context;
          const last = messages.at(-1);
          return (
            last?.role === "assistant" &&
            last.content.some((part) => part.type === "text" && part.text.length > 0)
          );
        }),
        create: Effect.fn(function* (
          name: string,
          tools: ReadonlyArray<"add" | "save_note" | "withdraw" | "glob" | "explode" | "advance">,
          reviseTools = false,
          publish = false,
        ) {
          const conversation = yield* harness.createConversation({
            name,
            // Only a conversation with phases is told which one it is in.
            extensions: {
              remove: [
                ...(reviseTools ? [] : [ReviseTools]),
                ...(publish ? [] : [Publish]),
                ...(tools.includes("advance") ? [] : [Phases]),
              ],
            },
            tools: tools.map((tool) =>
              tool === "add"
                ? Add
                : tool === "withdraw"
                  ? Withdraw
                  : tool === "glob"
                    ? AI.Glob
                    : tool === "explode"
                      ? Explode
                      : tool === "advance"
                        ? Advance
                        : SaveNote,
            ),
            instructions: "You are terse. Use your tools whenever they apply.",
          });
          return conversation.id;
        }),
        prompt: Effect.fn(function* (name: string, text: string, requestId: string) {
          const conversation = yield* harness.conversationByName(name);
          const submission = yield* conversation.submit({
            type: "input",
            content: text,
            requestId,
          });
          const settled = yield* submission.wait;
          return { status: settled.status, submission: submission.id, offered };
        }),
        disable: Effect.fn(function* (name: string, tool: "add" | "save_note") {
          const conversation = yield* harness.conversationByName(name);
          yield* conversation.configure({ tools: { remove: [tool === "add" ? Add : SaveNote] } });
        }),
        enable: Effect.fn(function* (name: string, tool: "add" | "save_note") {
          const conversation = yield* harness.conversationByName(name);
          yield* conversation.configure({ tools: { add: [tool === "add" ? Add : SaveNote] } });
        }),
        addCodeMode: Effect.fn(function* (name: string) {
          const conversation = yield* harness.conversationByName(name);
          yield* conversation.configure({ tools: { add: [Programs] } });
        }),
        /** The tools the model is offered, by name. */
        offered: Effect.fn(function* (name: string) {
          const conversation = yield* harness.conversationByName(name);
          return (yield* conversation.agent).tools.map((tool) => tool.name).sort();
        }),
        /** A section (code mode by default) of the system prompt the conversation was last sent. */
        section: Effect.fn(function* (name: string, key = "codemode") {
          const conversation = yield* harness.conversationByName(name);
          return promptSection((yield* conversation.context).messages, key) ?? null;
        }),
        /** The programs the model sent the `codemode` tool. */
        programs: Effect.fn(function* (name: string) {
          const conversation = yield* harness.conversationByName(name);
          return codemodePrograms((yield* conversation.context).messages);
        }),
        toolResults: Effect.fn(function* (name: string) {
          const conversation = yield* harness.conversationByName(name);
          const { messages } = yield* conversation.context;
          return messages.flatMap((message) =>
            message.role === "toolResult"
              ? [
                  {
                    tool: message.toolName,
                    isError: message.isError,
                    text: message.content
                      .map((part) => (part.type === "text" ? part.text : ""))
                      .join(""),
                  },
                ]
              : [],
          );
        }),
        tools: Effect.fn(function* (name: string) {
          const conversation = yield* harness.conversationByName(name);
          const agent = yield* conversation.agent;
          return agent.tools.map((tool) => tool.name);
        }),
        transcript: Effect.fn(function* (name: string) {
          const conversation = yield* harness.conversationByName(name);
          const { messages } = yield* conversation.context;
          return JSON.parse(JSON.stringify(messages)) as unknown;
        }),
        list: () => harness.listConversations,
        resume: Effect.fn(function* () {
          const raw = yield* harness.raw;
          raw.resume();
          yield* harness.waitForIdle.pipe(Effect.timeoutOption("20 seconds"));
        }),
        inspect: Effect.fn(function* (name: string) {
          const inspection = yield* harness.inspect;
          const raw = yield* harness.raw;
          const conversation = yield* harness.conversationByName(name);
          const { messages } = yield* conversation.context;
          return JSON.parse(
            JSON.stringify({
              scheduling: inspection.scheduling,
              wake: raw.wake(),
              tasks: inspection.tasks.map((task) => ({
                kind: task.record.kind,
                state: task.state,
              })),
              submissions: inspection.submissions.map((submission) => submission.status),
              messages: messages.map((message) => message.role),
            }),
          ) as unknown;
        }),
      };
    });
  }).pipe(Effect.provide(HarnessLive)),
) {}
