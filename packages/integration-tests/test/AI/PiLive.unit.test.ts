import { failureOf, inFlight, liveOf } from "@alchemy.run/pi/Live";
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
            status: "running",
            input: { millis: 1500 },
            output: "half",
          },
        ]);
      }),
  );

  test.effect("a call Pi parks, under whichever name, is waiting", () =>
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
      expect(live.tools.map((tool) => tool.status)).toEqual(["waiting", "waiting", "pending"]);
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
          status: "done",
          input: { a: 1, b: 2 },
          parent: "call-1",
          isError: true,
        },
        {
          callId: "call-1/b",
          name: "add",
          status: "running",
          input: { a: 3, b: 4 },
          parent: "call-1",
        },
      ]);
    }),
  );

  test.effect("a request that is tried again says when and why", () =>
    Effect.sync(() => {
      const live = liveOf(view({ generation: { attempt: 2, retry: { at: 1700, error: "busy" } } }));
      expect(live).toEqual({ text: "", tools: [], retry: { error: "busy", at: 1700 } });
      expect(inFlight(live)).toBe(true);
    }),
  );

  test.effect("only a compaction the answer waits for is reported", () =>
    Effect.sync(() => {
      const compaction = (blocking: boolean) => ({
        compactions: [{ taskId: 1, trigger: "threshold", blocking, attempt: 1 }],
      });
      expect(liveOf(view(compaction(true)))).toEqual({ text: "", tools: [], compacting: true });
      expect(liveOf(view(compaction(false)))).toEqual({ text: "", tools: [] });
    }),
  );

  test.effect("a run that ended without an answer says why", () =>
    Effect.sync(() => {
      const failed = (reason: string, detail?: string) =>
        failureOf(view({ runFailure: { taskId: 1, inputs: [], reason, detail } }));
      expect(failed("model_error", "overloaded")).toEqual({
        reason: "error",
        message: "overloaded",
      });
      expect(failed("faulted")).toEqual({ reason: "error" });
      expect(failed("aborted")).toEqual({ reason: "interrupted" });
      expect(failed("turn_limit", "3 turns")).toEqual({ reason: "limit", message: "3 turns" });
      // A run Pi ended to start over, or with nothing to answer, did not fail.
      expect(failed("reset")).toBeUndefined();
      expect(failed("nothing_to_answer")).toBeUndefined();
      expect(failureOf(view({}))).toBeUndefined();
    }),
  );
});
