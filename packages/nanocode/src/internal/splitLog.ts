import type {
  QueuedMessage,
  SessionEvent,
  SessionLive,
  SessionState,
} from "@alchemy.run/ai/Session";
import type { Contracts } from "nanocode-ts";
import { agentEvent, isPrompt, itemOf, Progress, type RequestIds } from "./history.ts";
import { modelCall } from "./telemetry.ts";

// The pinned runner appends child logs in a separate sequence space.
export const childSequence = 4_398_046_511_104;

export type Checkpoint = ReturnType<SplitLog["checkpoint"]>;

type Outcome = Pick<SessionState, "stopReason" | "error">;

const failed = (detail: unknown): Outcome => ({
  stopReason: "error",
  error: typeof detail === "string" ? detail : JSON.stringify(detail),
});

/**
 * A session's transcript and state, from its events in the order they happened. It
 * goes by request, never by `seq`: a warm runtime, a reopened one and the live feed
 * each number the same event their own way (nanocodexyz/nanocode#1589).
 */
export class SplitLog {
  constructor(
    private readonly contextWindow = 128_000,
    saved?: Checkpoint,
    /** The requests that finished: GateLog can republish their events when it reopens. */
    private readonly completed: RequestIds = new Set<string>(),
    /** The steers that turns were given. Both only grow, so neither is in the checkpoint. */
    private readonly steers: RequestIds = new Set<string>(),
  ) {
    if (!saved) return;
    this.ordinal = saved.ordinal;
    this.partial = saved.partial;
    this.active = saved.active;
    this.latest = saved.latest;
    this.live = saved.live;
    this.outcome = saved.outcome;
    if (saved.used !== undefined) this.usage = { used: saved.used, size: contextWindow };
    for (const message of saved.pending) this.pending.set(message.id, message);
  }

  checkpoint() {
    return {
      ordinal: this.ordinal,
      partial: this.partial,
      active: this.active,
      latest: this.latest,
      live: this.live,
      outcome: this.outcome,
      used: this.usage?.used,
      pending: [...this.pending.values()],
    };
  }
  private readonly progress = new Progress();
  private outcome: Outcome = {};
  private usage?: SessionState["usage"];
  active?: string;
  /** The prompt that was accepted last. */
  private latest?: string;
  /** The `seq` of the last item. */
  ordinal = 0;
  /** Whether it lacks the start of the running turn, so its items are numbered too low. */
  partial = false;
  private live: SessionLive = { text: "", tools: [] };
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

  /** End a request the runner gave up without logging it. Its report has the `error`. */
  giveUp(id: string, error: unknown): SessionEvent[] {
    if (this.completed.has(id)) return [];
    const outcome = failed(error ?? "failed");
    // One left behind by turns that came after it says nothing of how the session ended.
    if (!this.active && this.latest === id) this.outcome = outcome;
    return this.end(id, outcome);
  }

  private end(id: string, outcome: Outcome): SessionEvent[] {
    const updates: SessionEvent[] = [];
    this.completed.add(id);
    this.pending.delete(id);
    if (this.active === id) {
      this.outcome = outcome;
      this.active = undefined;
      this.live = this.progress.reset();
      updates.push(this.draft());
    }
    updates.push(this.status());
    return updates;
  }

  /** End a turn that never said it was over, once the log goes on with the next one. */
  settle() {
    if (this.active) this.end(this.active, {});
  }

  accept(event: Contracts.LoggedEvent, transient = false): SessionEvent[] {
    const updates: SessionEvent[] = [];
    if (!transient) {
      if (event.seq >= childSequence) return updates;
      const id = event.request_id;
      if (id && this.completed.has(id)) return updates;
      const prompt = isPrompt(event);
      // A cold runner was seen to record the prompt of an unfinished turn twice.
      if (id && prompt && (id === this.active || this.pending.has(id))) return updates;
      const agent = agentEvent(event);
      const item = itemOf(event, this.steers);
      if (id && prompt && item?.type === "user") {
        this.latest = id;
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
        const { status, error } = agent.payload;
        const outcome: Outcome =
          status === "cancelled"
            ? { stopReason: "cancelled" }
            : agent.type === "run.failed" || status === "failed" || error != null
              ? failed(error ?? status ?? "failed")
              : { stopReason: "end_turn" };
        updates.push(...this.end(id, outcome));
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
