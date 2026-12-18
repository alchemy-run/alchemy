export default {
  async fetch(request?: Request) {
    const body = (await request?.text()) ?? "";
    if (body.includes("hold-for-interrupt"))
      await new Promise((resolve) => setTimeout(resolve, 5000));
    const tool =
      !body.includes("check-private-tools") || body.includes("confirmed-record")
        ? undefined
        : body.includes("found-record")
          ? "confirm"
          : "mcp__catalog__lookup";
    const events = [
      {
        type: "message_start",
        message: {
          type: "message",
          id: "msg_split",
          model: "claude-haiku-5-5",
          role: "assistant",
          content: [],
          usage: { input_tokens: 1, output_tokens: 0 },
        },
      },
      {
        type: "content_block_start",
        index: 0,
        content_block: tool
          ? { type: "tool_use", id: "toolu_" + tool, name: tool, input: {} }
          : { type: "text", text: "" },
      },
      {
        type: "content_block_delta",
        index: 0,
        delta: tool
          ? { type: "input_json_delta", partial_json: "{}" }
          : { type: "text_delta", text: "split-ok" },
      },
      { type: "content_block_stop", index: 0 },
      {
        type: "message_delta",
        delta: { stop_reason: tool ? "tool_use" : "end_turn" },
        usage: { output_tokens: 1 },
      },
      { type: "message_stop" },
    ];
    return new Response(
      events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
      { headers: { "content-type": "text/event-stream" } },
    );
  },
};
