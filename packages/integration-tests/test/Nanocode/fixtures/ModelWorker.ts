export default {
  async fetch(request?: Request) {
    const body = (await request?.text()) ?? "";
    const declared = body.includes("declared-instructions");
    const tool = declared
      ? body.includes("tool_result")
        ? undefined
        : "whoami"
      : !body.includes("check-private-tools") || body.includes("confirmed-record")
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
          : {
              type: "text_delta",
              text: declared
                ? body.includes("owner-alice")
                  ? "verified"
                  : "incorrect"
                : "split-ok",
            },
      },
      { type: "content_block_stop", index: 0 },
      {
        type: "message_delta",
        delta: { stop_reason: tool ? "tool_use" : "end_turn" },
        usage: { output_tokens: 1 },
      },
      { type: "message_stop" },
    ];
    const frames = events.map(
      (event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
    );
    const headers = { "content-type": "text/event-stream" };
    if (!body.includes("hold-for-interrupt")) return new Response(frames.join(""), { headers });
    // Let the client observe a real model delta before it cancels this turn.
    const encode = (s: string) => new TextEncoder().encode(s);
    return new Response(
      new ReadableStream({
        async start(controller) {
          controller.enqueue(encode(frames.slice(0, 3).join("")));
          await new Promise((resolve) => setTimeout(resolve, 5000));
          if (controller.desiredSize !== null) {
            controller.enqueue(encode(frames.slice(3).join("")));
            controller.close();
          }
        },
      }),
      { headers },
    );
  },
};
