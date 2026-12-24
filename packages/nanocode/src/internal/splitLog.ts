import type {
  QueuedMessage,
  SessionEvent,
  SessionLive,
  SessionState,
} from "@alchemy.run/ai/Session";
import type { Contracts } from "nanocode-ts";
import { agentEvent, itemOf, Progress } from "./history.ts";
import { modelCall } from "./telemetry.ts";

// The pinned runner appends child logs in a separate sequence space.
export const childSequence = 4_398_046_511_104;

export type Checkpoint = ReturnType<SplitLog["checkpoint"]>;

export class SplitLog {
  constructor(
    private readonly contextWindow = 128_000,
    saved?: Checkpoint,
    /** The requests that finished: GateLog can republish their events when it reopens. */
    private readonly completed: {
      has(id: string): boolean;
      add(id: string): unknown;
    } = new Set<string>(),
  ) {
    if (!saved) return;
    this.cursor = saved.cursor;
    this.ordinal = saved.ordinal;
    this.active = saved.active;
    this.live = saved.live;
    this.outcome = saved.outcome;
    if (saved.used !== undefined) this.usage = { used: saved.used, size: contextWindow };
    for (const id of saved.steers) this.steers.add(id);
    for (const message of saved.pending) this.pending.set(message.id, message);
  }

  checkpoint() {
    return {
      cursor: this.cursor,
      ordinal: this.ordinal,
      active: this.active,
      live: this.live,
      outcome: this.outcome,
      used: this.usage?.used,
      steers: [...this.steers],
      pending: [...this.pending.values()],
    };
  }
  private readonly progress = new Progress();
  private outcome: Pick<SessionState, "stopReason" | "error"> = {};
  private usage?: SessionState["usage"];
  cursor = 0;
  active?: string;
  private ordinal = 0;
  private live: SessionLive = { text: "", tools: [] };
  private readonly steers = new Set<string>();
  private readonly pending = new Map<string, QueuedMessage>();

  /** Whether the session was given this request, as a turn or as a steer that a turn read. */
  knows(id: string): boolean {
    return (
      id === this.active || this.pending.has(id) || this.steers.has(id) || this.completed.has(id)
    );
  }

  state(): SessionState {
    return {
      ...this.outcome,
      ...(this.usage ? { usage: this.usage } : {}),
      status: this.active || this.pending.size ? "working" : "idle",
      queued: [...this.pending.values()],
      ...(this.active ? { live: this.live } : {}),
    };
  }

  status(): SessionEvent {
    const { live: _, ...state } = this.state();
    return { type: "status", ...state };
  }

  draft(): SessionEvent {
    return { type: "live", ...this.live };
  }

  accept(event: Contracts.LoggedEvent, transient = false): SessionEvent[] {
    const updates: SessionEvent[] = [];
    if (!transient) {
      if (event.seq <= this.cursor || event.seq >= childSequence) return updates;
      this.cursor = event.seq;
      const id = event.request_id;
      if (id && this.completed.has(id)) return updates;
      const agent = agentEvent(event);
      const prompt = agent?.type === "input.accepted" && agent.payload.kind !== "steer";
      // A cold runner was seen to record the prompt of an unfinished turn twice.
      if (id && prompt && (id === this.active || this.pending.has(id))) return updates;
      const item = itemOf(event, this.steers);
      if (id && prompt && item?.type === "user") {
        this.pending.set(id, { id, text: item.text, delivery: "queue" });
        updates.push(this.status());
      }
      if (id && agent?.type === "run.started") {
        this.outcome = {};
        this.active = id;
        this.pending.delete(id);
        updates.push(this.status());
      }
      const call = modelCall(event);
      if (call && call.inputTokens + call.outputTokens > 0) {
        this.usage = { used: call.inputTokens + call.outputTokens, size: this.contextWindow };
      }
      if (item) updates.push({ type: "item", item, seq: ++this.ordinal });
      if (id && (agent?.type === "run.completed" || agent?.type === "run.failed")) {
        this.completed.add(id);
        this.pending.delete(id);
        if (this.active === id) {
          const status = agent.payload.status;
          const detail = agent.payload.error ?? status ?? "failed";
          this.outcome =
            status === "cancelled"
              ? { stopReason: "cancelled" }
              : agent.type === "run.failed" || status === "failed" || agent.payload.error != null
                ? {
                    stopReason: "error",
                    error: typeof detail === "string" ? detail : JSON.stringify(detail),
                  }
                : { stopReason: "end_turn" };
          this.active = undefined;
          this.live = this.progress.reset();
          updates.push(this.draft());
        }
        updates.push(this.status());
      }
    }
    if (this.active && event.request_id === this.active) {
      const draft = this.progress.update(event, !transient, this.live);
      if (draft) {
        this.live = draft;
        updates.push(this.draft());
      }
    }
    return updates;
  }
}
