const encode = (frames: readonly { type: string; [field: string]: unknown }[]) =>
  frames.map((frame) => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join("");

export const sse = (text: string) =>
  new Response(text, { headers: { "content-type": "text/event-stream" } });

/** A Messages stream that answers `text`. */
export const claude = (text: string) =>
  encode([
    {
      type: "message_start",
      message: {
        id: "msg_1",
        model: "claude-haiku-5-5",
        type: "message",
        role: "assistant",
        content: [],
        usage: { input_tokens: 1, output_tokens: 0 },
      },
    },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
    { type: "message_stop" },
  ]);

/** A Responses stream that answers `text`. */
export const codex = (text: string) => {
  const item = {
    id: "msg_1",
    role: "assistant",
    type: "message",
    content: [{ type: "output_text", text }],
    status: "completed",
  };
  return encode([
    { type: "response.created", response: { id: "resp_1", status: "in_progress" } },
    {
      type: "response.output_item.added",
      output_index: 0,
      item: { ...item, content: [], status: "in_progress" },
    },
    {
      type: "response.output_text.delta",
      content_index: 0,
      delta: text,
      item_id: item.id,
      output_index: 0,
    },
    { type: "response.output_item.done", output_index: 0, item },
    {
      type: "response.completed",
      response: {
        id: "resp_1",
        status: "completed",
        output: [item],
        usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
      },
    },
  ]);
};
