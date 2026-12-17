import type { SessionEntry, SessionItem } from "@alchemy.run/ai/Session";
import type { AgentRuntime, Contracts } from "nanocode-ts";

function itemOf(event: Contracts.LoggedEvent, steers: Set<string>): SessionItem | undefined {
  const envelope = event.event as {
    source?: string;
    event?: { type: string; payload: Record<string, unknown> };
  };
  if (envelope?.source !== "agent" || !envelope.event) return;
  const { type, payload: p } = envelope.event;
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
      const result = p.result as { output?: string; success?: boolean } | null;
      return {
        type: "tool",
        callId: String(p.call_id),
        name: String(p.tool),
        isError: result?.success !== true,
        output: result?.output ?? "",
      };
    }
  }
}

export async function transcript(
  agent: AgentRuntime.AgentRuntime,
  scope: string,
  after = 0,
  limit = Infinity,
  requestId?: string,
) {
  const items: SessionEntry[] = [];
  const steers = new Set<string>();
  // GateLog rewrites event offsets when a turn is compacted on reopen.
  let ordinal = 0,
    cursor = 0;
  while (items.length < limit) {
    const page = await agent.page(scope, cursor, 128, requestId);
    for (const event of page.events) {
      const item = itemOf(event, steers);
      if (item && ++ordinal > after) items.push({ seq: ordinal, item });
    }
    if (!page.has_more) break;
    if (page.next_cursor <= cursor) throw new Error("Nanocode log cursor did not advance");
    cursor = page.next_cursor;
  }
  return items;
}
