import { inFlight, liveOf, stoppedOf, usageOf } from "@alchemy.run/pi/Live";
import { describe, expect, test } from "@alchemy.run/test";
import type { ConversationView } from "@earendil-works/pi-durable";
import * as Effect from "effect/Effect";

const tags = ["unit", "provider:pi"];

/** A conversation as Pi publishes it, with `live` as its `pi.live` document. */
const view = (live: unknown, entries: ReadonlyArray<unknown> = []) =>
  ({ docs: { "pi.live": live }, entries }) as unknown as ConversationView;

/** The entry of the answer that made the call `id`. */
const asked = (id: string, input: unknown) => ({
  id: 3,
  model: [
    {
      role: "assistant",
      content: [{ type: "toolCall", id, name: "wait", arguments: input }],
    },
  ],
});

/** An entry of one answer by the model `full`, with what the model counted. */
const answered = (message: object, tokens = 0) => ({
  id: 2,
  model: [
    {
      role: "assistant",
      model: "full",
      content: [],
      usage: { input: tokens, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: tokens },
      ...message,
    },
  ],
});

describe("what a Pi conversation has in flight", { tags }, () => {
  test.effect("a conversation that has run nothing has nothing in flight", () =>
    Effect.sync(() => {
      expect(liveOf(view(undefined))).toEqual({ text: "", tools: [] });
      expect(inFlight(liveOf(view({})))).toBe(false);
    }),
  );

  test.effect("the answer so far and its reasoning are read from the partial message", () =>
    Effect.sync(() => {
      const live = liveOf(
        view({
          generation: {
            attempt: 1,
            message: {
              content: [
                { type: "thinking", thinking: "Hm." },
                { type: "text", text: "Looking" },
                { type: "toolCall", id: "call-1", name: "wait", arguments: { millis: 5 } },
              ],
            },
          },
        }),
      );
      expect(live).toEqual({
        text: "Looking",
        reasoning: "Hm.",
        // A call the model is still writing has not started.
        tools: [{ callId: "call-1", name: "wait", status: "pending", input: { millis: 5 } }],
      });
    }),
  );

  test.effect(
    "a running call keeps what it was called with, and a stored one is not in flight",
    () =>
      Effect.sync(() => {
        const live = liveOf(
          view(
            {
              tools: [
                { callId: "call-1", name: "wait", status: "running", output: "half" },
                { callId: "call-2", name: "wait", status: "done", entry: 5 },
              ],
            },
            [asked("call-1", { millis: 1500 })],
          ),
        );
        expect(live.tools).toEqual([
          {
            callId: "call-1",
            name: "wait",
            status: "in_progress",
            input: { millis: 1500 },
            output: "half",
          },
        ]);
      }),
  );

  test.effect("a call Pi parks, under whichever name, is in progress", () =>
    Effect.sync(() => {
      const live = liveOf(
        view({
          tools: [
            { callId: "a", name: "approve", status: "sleeping" },
            { callId: "b", name: "delegate", status: "waiting" },
            { callId: "c", name: "wait", status: "pending" },
          ],
        }),
      );
      expect(live.tools.map((tool) => tool.status)).toEqual([
        "in_progress",
        "in_progress",
        "pending",
      ]);
    }),
  );

  test.effect("a call a tool made stays in flight once it is done, with how it ended", () =>
    Effect.sync(() => {
      const live = liveOf(
        view({
          tools: [{ callId: "call-1", name: "codemode", status: "running" }],
          nestedTools: [
            {
              callId: "call-1/a",
              name: "add",
              status: "done",
              parentCallId: "call-1",
              arguments: { a: 1, b: 2 },
              summary: { isError: true },
            },
            {
              callId: "call-1/b",
              name: "add",
              status: "done",
              parentCallId: "call-1",
              arguments: { a: 5, b: 6 },
              summary: { isError: false },
            },
            {
              callId: "call-1/c",
              name: "add",
              status: "running",
              parentCallId: "call-1",
              arguments: { a: 3, b: 4 },
            },
          ],
        }),
      );
      expect(live.tools.slice(1)).toEqual([
        {
          callId: "call-1/a",
          name: "add",
          status: "failed",
          input: { a: 1, b: 2 },
          parent: "call-1",
        },
        {
          callId: "call-1/b",
          name: "add",
          status: "completed",
          input: { a: 5, b: 6 },
          parent: "call-1",
        },
        {
          callId: "call-1/c",
          name: "add",
          status: "in_progress",
          input: { a: 3, b: 4 },
          parent: "call-1",
        },
      ]);
    }),
  );

  test.effect("a request that is tried again is a notice that says why", () =>
    Effect.sync(() => {
      const live = liveOf(view({ generation: { attempt: 2, retry: { at: 1700, error: "busy" } } }));
      expect(live).toEqual({
        text: "",
        tools: [],
        notice: { title: "Trying again", severity: "warning", description: "busy" },
      });
      expect(inFlight(live)).toBe(true);
    }),
  );

  test.effect("only a compaction the answer waits for is reported", () =>
    Effect.sync(() => {
      const compaction = (blocking: boolean) => ({
        compactions: [{ taskId: 1, trigger: "threshold", blocking, attempt: 1 }],
      });
      expect(liveOf(view(compaction(true)))).toEqual({
        text: "",
        tools: [],
        compaction: { status: "in_progress" },
      });
      expect(liveOf(view(compaction(false)))).toEqual({ text: "", tools: [] });
      // One that failed is reported while its run is still on, not after.
      const failed = { compactionFailure: { taskId: 1, trigger: "overflow", error: "Too long" } };
      expect(liveOf(view({ ...failed, run: { taskId: 2 } }))).toEqual({
        text: "",
        tools: [],
        compaction: { status: "failed", error: "Too long" },
      });
      expect(liveOf(view(failed))).toEqual({ text: "", tools: [] });
    }),
  );

  test.effect("an idle conversation says how its newest run ended", () =>
    Effect.sync(() => {
      const entry = { id: 1, model: [] };
      const failed = (reason: string, detail?: string) =>
        stoppedOf(view({ runFailure: { taskId: 1, inputs: [], reason, detail } }, [entry]));
      expect(failed("model_error", "overloaded")).toEqual({
        stopReason: "error",
        error: "overloaded",
      });
      expect(failed("faulted")).toEqual({ stopReason: "error" });
      expect(failed("aborted")).toEqual({ stopReason: "cancelled" });
      expect(failed("turn_limit", "3 turns")).toEqual({ stopReason: "max_turn_requests" });
      // A run Pi ended to start over, or with nothing to answer, did not fail.
      expect(failed("reset")).toEqual({ stopReason: "end_turn" });
      expect(failed("nothing_to_answer")).toEqual({ stopReason: "end_turn" });
      // A run that answered.
      expect(stoppedOf(view({}, [entry]))).toEqual({ stopReason: "end_turn" });
      // How its model ended the answer, where it says more than that it did.
      expect(stoppedOf(view({}, [answered({ stopReason: "length" })]))).toEqual({
        stopReason: "max_tokens",
      });
      expect(
        stoppedOf(view({}, [answered({ stopReason: "stop", rawStopReason: "content-filter" })])),
      ).toEqual({ stopReason: "refusal" });
      // Nothing in its transcript: it has had no turn.
      expect(stoppedOf(view({}))).toBeUndefined();
    }),
  );

  test.effect("how full the context is comes from the newest answer and its model's window", () =>
    Effect.sync(() => {
      const sizeOf = (model: string) => (model === "full" ? 128_000 : undefined);
      expect(usageOf(view({}, [answered({}, 120_000)]), sizeOf)).toEqual({
        used: 120_000,
        size: 128_000,
      });
      // No answer yet, an answer that counted nothing, a model the harness does not list.
      expect(usageOf(view({}), sizeOf)).toBeUndefined();
      expect(usageOf(view({}, [answered({})]), sizeOf)).toBeUndefined();
      expect(usageOf(view({}, [answered({ model: "other" }, 5)]), sizeOf)).toBeUndefined();
    }),
  );
});
