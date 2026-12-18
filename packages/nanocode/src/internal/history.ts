import type { LiveTool, SessionLive, SessionEntry, SessionItem } from "@alchemy.run/ai/Session";
import type { AgentRuntime, Contracts } from "nanocode-ts";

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

export const publishedProgress = ["tool.call", "tool.notification", "tool.result"];

export function progress(
  event: Contracts.LoggedEvent,
  published: boolean,
  live: SessionLive = { text: "", tools: [] },
  timed?: (tool: LiveTool) => void,
): SessionLive | undefined {
  const agent = agentEvent(event);
  if (!agent || publishedProgress.includes(agent.type) !== published) return;
  const { type, payload: p } = agent;
  switch (type) {
    case "model.call.started":
      return { text: "", tools: [] };
    case "assistant.delta":
      return { ...live, text: live.text + String(p.text) };
    case "reasoning.summary.delta":
      return { ...live, reasoning: (live.reasoning ?? "") + String(p.text) };
    case "tool.input.delta":
    case "tool.call":
    case "tool.notification":
    case "tool.result": {
      const callId = String(p.call_id);
      const previous = live.tools.find((tool) => tool.callId === callId);
      const tool: LiveTool = {
        callId,
        name: typeof p.tool === "string" ? p.tool : (previous?.name ?? ""),
        parent: typeof p.parent_call_id === "string" ? p.parent_call_id : previous?.parent,
        input: p.arguments ?? previous?.input,
        status: "in_progress",
      };
      let next = tool;
      if (type === "tool.input.delta")
        next = {
          ...tool,
          status: "pending",
          input: (typeof previous?.input === "string" ? previous.input : "") + String(p.text),
        };
      if (type === "tool.notification")
        next = { ...tool, output: ((previous?.output ?? "") + String(p.text)).slice(-4096) };
      if (type === "tool.result") {
        const { output, isError } = toolResult(p);
        next = { ...tool, status: isError ? "failed" : "completed", output: output.slice(-4096) };
      }
      if (type === "tool.call" || type === "tool.result") timed?.(next);
      const tools = previous
        ? live.tools.map((t) => (t === previous ? next : t))
        : [...live.tools, next];
      return { ...live, tools };
    }
  }
}
