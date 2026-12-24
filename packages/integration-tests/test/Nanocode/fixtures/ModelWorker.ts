function reply(body: string): { tool?: string; input?: object; text?: string } {
  const answered = body.includes("tool_result");
  const revision = /revision-(one|two)/.exec(body);
  if (revision) return { text: revision[1]! };
  if (body.includes("check-python-runner")) {
    if (answered) return { text: body.includes("109876463") ? "python-ok" : "python-failed" };
    return { tool: "Bash", input: { command: "python -c 'print(1234567 * 89)'" } };
  }
  if (body.includes("check-file-")) {
    if (answered) return { text: body.includes("left-behind") ? "found" : "missing" };
    const command = body.includes("check-file-write")
      ? "echo left-behind > /workspace/note.txt; cat /workspace/note.txt"
      : "cat /workspace/note.txt";
    return { tool: "Bash", input: { command } };
  }
  if (body.includes("check-child-runner")) {
    if (answered) return { text: "spawned" };
    return {
      tool: "spawn_agent",
      input: {
        role: "worker",
        task: "Return the child marker.",
        output_contract: { kind: "string" },
        harness: null,
        model: null,
        reasoning_mode: null,
        thinking: null,
      },
    };
  }
  if (body.includes("Return the child marker.") && !answered)
    return { tool: "submit_result", input: { output: "child-ok" } };
  if (body.includes("declared-instructions")) {
    if (!answered) return { tool: "whoami" };
    return { text: body.includes("owner-alice") ? "verified" : "incorrect" };
  }
  if (body.includes("check-mcp-discovery")) {
    if (body.includes("found-record")) return { text: "mcp-ok" };
    // Asking again would hide why the call failed.
    const result = body.indexOf("tool_result");
    return result < 0
      ? { tool: "mcp__catalog__lookup" }
      : { text: body.slice(result, result + 500) };
  }
  if (body.includes("check-private-tools") && !body.includes("confirmed-record"))
    return { tool: body.includes("found-record") ? "confirm" : "mcp__catalog__lookup" };
  return { text: "split-ok" };
}

export default {
  async fetch(request?: Request) {
    const body = (await request?.text()) ?? "";
    const { tool, input = {}, text } = reply(body);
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
          ? { type: "input_json_delta", partial_json: JSON.stringify(input) }
          : { type: "text_delta", text },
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
