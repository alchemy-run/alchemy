import { read, type LogEvent } from "@alchemy.run/anthropic/AI/Transcript";
import { describe, expect, it } from "@alchemy.run/test";

let at = 0;
/** An event the session processed, each one later than the last. */
const event = (type: string, fields: Record<string, unknown> = {}): LogEvent => ({
  type,
  id: `sevt_${++at}`,
  processed_at: new Date(1_800_000_000_000 + at * 1000).toISOString(),
  ...fields,
});
const said = (text: string) => [{ type: "text", text }];
const idle = (reason: string, fields: Record<string, unknown> = {}) =>
  event("session.status_idle", { stop_reason: { type: reason, ...fields } });

describe("a Managed Agents session's events", { tags: ["unit", "provider:anthropic"] }, () => {
  it("an answer and the tools it calls are one item, stored when something follows", () => {
    const use = event("agent.custom_tool_use", { name: "passphrase", input: { door: "north" } });
    const asked = [
      event("session.status_running"),
      event("user.message", { content: said("Which word?") }),
      event("agent.message", { content: said("Looking.") }),
      use,
      idle("requires_action", { event_ids: [use.id] }),
    ];

    // The session waits on the tool: the turn is still on, and nothing of the answer is stored.
    const waiting = read(asked, 200_000);
    expect(waiting.state.status).toBe("working");
    expect(waiting.state.stopReason).toBeUndefined();
    expect(waiting.entries.map(({ item }) => item.type)).toEqual(["user"]);
    expect(waiting.live).toEqual({
      text: "Looking.",
      tools: [
        { callId: use.id, name: "passphrase", status: "in_progress", input: { door: "north" } },
      ],
    });
    expect(waiting.pending).toEqual([{ id: use.id, name: "passphrase", input: { door: "north" } }]);

    const answered = read(
      [
        ...asked,
        event("user.custom_tool_result", { custom_tool_use_id: use.id, content: said("plum") }),
        event("session.status_running"),
        event("agent.message", { content: said("plum") }),
        event("span.model_request_end", { model_usage: { input_tokens: 900, output_tokens: 100 } }),
        idle("end_turn"),
      ],
      200_000,
    );
    expect(answered.state).toEqual({
      status: "idle",
      queued: [],
      stopReason: "end_turn",
      usage: { used: 1000, size: 200_000 },
    });
    expect(answered.entries).toEqual([
      { seq: 1, item: { type: "user", text: "Which word?" } },
      {
        seq: 2,
        item: {
          type: "assistant",
          text: "Looking.",
          toolCalls: [{ id: use.id, name: "passphrase", input: { door: "north" } }],
        },
      },
      {
        seq: 3,
        item: { type: "tool", callId: use.id, name: "passphrase", output: "plum", isError: false },
      },
      { seq: 4, item: { type: "assistant", text: "plum", toolCalls: [] } },
    ]);
    expect(answered.pending).toEqual([]);
    expect(answered.answer).toBe("plum");
  });

  it("a message the agent has not read is queued, and takes its place once it is read", () => {
    const first = event("user.message", { content: said("One.") });
    const turn = [first, event("agent.message", { content: said("1") }), idle("end_turn")];
    const second: LogEvent = { type: "user.message", id: "sevt_queued", content: said("Two.") };

    const queued = read([...turn, second], undefined);
    expect(queued.state).toMatchObject({
      status: "working",
      queued: [{ id: "sevt_queued", text: "Two.", delivery: "queue" }],
    });
    expect(queued.entries.map(({ seq }) => seq)).toEqual([1, 2]);
    expect(queued.read.has("sevt_queued")).toBe(false);

    const taken = read(
      [
        ...turn,
        { ...second, processed_at: new Date(1_900_000_000_000).toISOString() },
        event("agent.message", { content: said("2") }),
        idle("end_turn"),
      ],
      undefined,
    );
    expect(taken.state).toEqual({ status: "idle", queued: [], stopReason: "end_turn" });
    expect(taken.entries.map(({ seq, item }) => [seq, item.type])).toEqual([
      [1, "user"],
      [2, "assistant"],
      [3, "user"],
      [4, "assistant"],
    ]);
    expect(taken.read.has("sevt_queued")).toBe(true);
  });

  it("a turn says how it ended: stopped, refused, or failed with the session's error", () => {
    const started = [event("user.message", { content: said("Go.") })];
    expect(read([...started, event("user.interrupt"), idle("end_turn")], undefined).state).toEqual({
      status: "idle",
      queued: [],
      stopReason: "cancelled",
    });
    expect(read([...started, idle("refusal")], undefined).state.stopReason).toBe("refusal");
    expect(
      read(
        [
          ...started,
          event("session.error", { error: { type: "unknown_error", message: "It broke." } }),
          idle("retries_exhausted"),
        ],
        undefined,
      ).state,
    ).toEqual({ status: "idle", queued: [], stopReason: "error", error: "It broke." });
  });
});
