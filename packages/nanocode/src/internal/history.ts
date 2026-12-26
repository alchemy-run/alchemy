import type { LiveTool, SessionLive, SessionItem } from "@alchemy.run/ai/Session";
import type { Contracts } from "nanocode-ts";
import { LiveEvent } from "nanocode-ts/client";

export function agentEvent(event: Contracts.LoggedEvent) {
  const envelope = event.event as {
    source?: string;
    event?: { type: string; payload: Record<string, unknown> };
  };
  if (envelope?.source === "agent" && envelope.event?.payload) return envelope.event;
}

/** Whether the event starts a request's own turn, as a steer does not. */
export function isPrompt(event: Contracts.LoggedEvent) {
  const agent = agentEvent(event);
  return agent?.type === "input.accepted" && agent.payload.kind !== "steer";
}

/** What stands for a block without text. The backends name an image or a PDF differently. */
const placeholders: Record<string, string> = { input_image: "image", input_file: "document" };

function toolResult(p: Record<string, unknown>) {
  type Block = { type: string; text?: string };
  const result = p.result as {
    output?: string | Block[];
    content_blocks?: Block[];
    /** Where the Pi backend keeps its blocks. */
    content?: Block[];
    text?: string;
    success?: boolean;
  } | null;
  const output = result?.output ?? result?.content_blocks ?? result?.content ?? result?.text;
  return {
    isError: result?.success === undefined ? p.status !== "completed" : !result.success,
    output: Array.isArray(output)
      ? output
          .map((block) => block.text ?? `[${placeholders[block.type] ?? block.type}]`)
          .join("\n")
      : (output ?? (p.structured_result == null ? "" : JSON.stringify(p.structured_result))),
  };
}

/** Request IDs a log has recorded, however they are kept. */
export interface RequestIds {
  has(id: string): boolean;
  add(id: string): unknown;
}

export function itemOf(event: Contracts.LoggedEvent, steers: RequestIds): SessionItem | undefined {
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

  /** `previous` with what a delta adds to it. A new connection can send an item from its start. */
  private grow(previous: string, item: unknown, delta: unknown, offset: unknown) {
    const have = this.received.get(item) ?? 0;
    const text = append(previous, delta, offset, have);
    this.received.set(
      item,
      Math.max(have, typeof offset === "number" ? offset : have) + text.length - previous.length,
    );
    return text;
  }

  update(
    event: Contracts.LoggedEvent,
    published: boolean,
    live: SessionLive = { text: "", tools: [] },
    timed?: (tool: LiveTool, durationMs?: number) => void,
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
        const text = this.grow(live.text, frame.item, frame.delta, frame.offset);
        return text === live.text ? undefined : { ...live, text };
      }
      case "reasoning": {
        // The SDK's frame leaves out the offset and the item the runner counts it in.
        const { item_id, offset } = agent.payload;
        const previous = live.reasoning ?? "";
        const item = "reasoning:" + String(item_id ?? frame.item);
        const reasoning = this.grow(previous, item, frame.delta, offset);
        return reasoning === previous ? undefined : { ...live, reasoning };
      }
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
          const value = this.grow(input, "tool:" + callId, frame.delta, frame.offset);
          if (previous && value === input) return;
          next = { ...tool, status: "pending", input: value };
        }
        if (frame.type === "tool_output")
          next = { ...tool, output: ((previous?.output ?? "") + String(frame.text)).slice(-4096) };
        if (frame.type === "tool_end") {
          const { output, isError } = toolResult(agent.payload);
          next = { ...tool, status: isError ? "failed" : "completed", output: output.slice(-4096) };
        }
        if (frame.type === "tool_start") timed?.(next);
        if (frame.type === "tool_end")
          timed?.(
            next,
            typeof frame.duration_ns === "number" ? frame.duration_ns / 1e6 : undefined,
          );
        const tools = previous
          ? live.tools.map((t) => (t === previous ? next : t))
          : [...live.tools, next];
        return { ...live, tools };
      }
    }
  }
}
