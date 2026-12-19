import type { Contracts } from "@alchemy.run/nanocode";

const spawn = `text(JSON.stringify(await tools.spawn_agent({
  role: "worker",
  task: "Return the child marker.",
  output_contract: { kind: "string" },
  harness: null,
  model: null,
  reasoning_mode: null,
  thinking: null,
  budget_usd: null,
})))`;

// Each answer depends on the last message only: a parent asked to spawn-child
// spawns one child, a child submits its marker, and a child told to work-more
// submits again.
function reply(body: string): { code?: string; text?: string } {
  const last = JSON.stringify(JSON.parse(body).messages.at(-1));
  if (last.includes("tool_result") || last.includes("subagent_completion")) return { text: "done" };
  if (last.includes("work-more")) return { code: 'await tools.submit_result({ output: "more" })' };
  if (last.includes("spawn-child")) return { code: spawn };
  if (last.includes("Return the child marker."))
    return { code: 'await tools.submit_result({ output: "child-ok" })' };
  return { text: "ok" };
}

/** A Claude Messages stream whose parent spawns a child through a Code Mode cell. */
export const children: Contracts.RuntimeOptions["dispatch"] = async (request) => {
  const body = new TextDecoder().decode(
    request.body instanceof Uint8Array ? request.body : new Uint8Array(),
  );
  const { code, text } = reply(body);
  const events = [
    {
      type: "message_start",
      message: {
        type: "message",
        id: "msg_children",
        model: "claude-haiku-5-5",
        role: "assistant",
        content: [],
        usage: { input_tokens: 1000, output_tokens: 0 },
      },
    },
    {
      type: "content_block_start",
      index: 0,
      content_block: code
        ? { type: "tool_use", id: "toolu_" + body.length, name: "exec", input: {} }
        : { type: "text", text: "" },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: code
        ? { type: "input_json_delta", partial_json: JSON.stringify({ code }) }
        : { type: "text_delta", text },
    },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: { stop_reason: code ? "tool_use" : "end_turn" },
      usage: { output_tokens: 1000 },
    },
    { type: "message_stop" },
  ];
  return new Response(
    events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
};
