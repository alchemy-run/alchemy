import type { LiveTool, SessionLive, SessionEntry, SessionItem } from "@alchemy.run/ai/Session";
import type { AgentRuntime, Contracts } from "nanocode-ts";
import { LiveEvent } from "nanocode-ts/client";

export function agentEvent(event: Contracts.LoggedEvent) {
  const envelope = event.event as {
    source?: string;
    event?: { type: string; payload: Record<string, unknown> };
  };
  if (envelope?.source === "agent" && envelope.event?.payload) return envelope.event;
}

function toolResult(p: Record<string, unknown>) {
  type Block = { type: string; text?: string };
  const result = p.result as {
    output?: string | Block[];
    content_blocks?: Block[];
    text?: string;
    success?: boolean;
  } | null;
  const output = result?.output ?? result?.content_blocks ?? result?.text;
  return {
    isError: result?.success === undefined ? p.status !== "completed" : !result.success,
    output: Array.isArray(output)
      ? output.map((block) => block.text ?? "[image]").join("\n")
      : (output ?? (p.structured_result == null ? "" : JSON.stringify(p.structured_result))),
  };
}

export function itemOf(event: Contracts.LoggedEvent, steers: Set<string>): SessionItem | undefined {
  const agent = agentEvent(event);
  if (!agent) return;
  const { type, payload: p } = agent;
  switch (type) {
    case "input.accepted":
      // Nanocode records a steer both when accepted and when consumed.
      if (p.kind === "steer" && typeof p.request_id === "string") {
        if (steers.has(p.request_id)) return;
        steers.add(p.request_id);
      }
      if (typeof p.input === "string") return { type: "user", text: p.input };
      if (Array.isArray(p.input)) {
        const text = p.input.flatMap((part) =>
          part?.type === "text" && typeof part.text === "string" ? [part.text] : [],
        );
        return { type: "user", text: text.join("\n") };
      }
      break;
    case "assistant.message":
      return { type: "assistant", text: String(p.text), toolCalls: [] };
    case "tool.call":
      return {
        type: "assistant",
        text: "",
        toolCalls: [{ id: String(p.call_id), name: String(p.tool), input: p.arguments }],
      };
    case "tool.result": {
      return {
        type: "tool",
        callId: String(p.call_id),
        name: String(p.tool),
        ...toolResult(p),
      };
    }
  }
}

export async function transcript(
  agent: Pick<AgentRuntime.AgentRuntime, "page">,
  scope: string,
  requestId?: string,
  ordinal = 0,
  observe?: (event: Contracts.LoggedEvent) => void,
) {
  const items: SessionEntry[] = [];
  const steers = new Set<string>();
  let cursor = 0;
  while (true) {
    const page = await agent.page(scope, cursor, 128, requestId);
    for (const event of page.events) {
      observe?.(event);
      const item = itemOf(event, steers);
      if (item) items.push({ seq: ++ordinal, item });
    }
    if (!page.has_more) break;
    if (page.next_cursor <= cursor) throw new Error("Nanocode log cursor did not advance");
    cursor = page.next_cursor;
  }
  return items;
}

export const publishedProgress = [
  "model.call.started",
  "tool.call",
  "tool.notification",
  "tool.result",
];

// The SDK's animated Transcript queues rendering on timers. Both the Durable
// Object index and the live harness need the next SessionLive synchronously.
function append(previous: string, delta: unknown, offset: unknown, received: number) {
  const text = String(delta);
  const overlap = typeof offset === "number" ? Math.max(0, received - offset) : 0;
  return previous + text.slice(overlap);
}

export class Progress {
  private readonly received = new Map<unknown, number>();

  reset(): SessionLive {
    this.received.clear();
    return { text: "", tools: [] };
  }

  update(
    event: Contracts.LoggedEvent,
    published: boolean,
    live: SessionLive = { text: "", tools: [] },
    timed?: (tool: LiveTool) => void,
  ): SessionLive | undefined {
    const agent = agentEvent(event);
    if (!agent || publishedProgress.includes(agent.type) !== published) return;
    if (agent.type === "model.call.started") {
      return this.reset();
    }
    const frame = LiveEvent.fromLogged(event);
    if (!frame) return;
    switch (frame.type) {
      case "text": {
        const have = this.received.get(frame.item) ?? 0;
        const text = append(live.text, frame.delta, frame.offset, have);
        if (text === live.text) return;
        this.received.set(
          frame.item,
          Math.max(have, typeof frame.offset === "number" ? frame.offset : have) +
            text.length -
            live.text.length,
        );
        return { ...live, text };
      }
      case "reasoning":
        return { ...live, reasoning: (live.reasoning ?? "") + String(frame.delta) };
      case "tool_input":
      case "tool_start":
      case "tool_output":
      case "tool_end": {
        const callId = String(frame.call_id);
        const previous = live.tools.find((tool) => tool.callId === callId);
        const tool: LiveTool = {
          callId,
          name: typeof frame.name === "string" ? frame.name : (previous?.name ?? ""),
          parent: typeof frame.parent === "string" ? frame.parent : previous?.parent,
          input: frame.args ?? previous?.input,
          status: "in_progress",
        };
        let next = tool;
        if (frame.type === "tool_input") {
          if (previous && previous.status !== "pending") return;
          const input = typeof previous?.input === "string" ? previous.input : "";
          const value = append(input, frame.delta, frame.offset, input.length);
          if (previous && value === input) return;
          next = { ...tool, status: "pending", input: value };
        }
        if (frame.type === "tool_output")
          next = { ...tool, output: ((previous?.output ?? "") + String(frame.text)).slice(-4096) };
        if (frame.type === "tool_end") {
          const { output, isError } = toolResult(agent.payload);
          next = { ...tool, status: isError ? "failed" : "completed", output: output.slice(-4096) };
        }
        if (frame.type === "tool_start" || frame.type === "tool_end") timed?.(next);
        const tools = previous
          ? live.tools.map((t) => (t === previous ? next : t))
          : [...live.tools, next];
        return { ...live, tools };
      }
    }
  }
}
