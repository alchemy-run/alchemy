import { sameValue } from "alchemy/Util/equal";
import type { NativeDurableObjectState } from "alchemy/Workers/Workerd/DurableObjectState";
import type { Contracts } from "nanocode-ts";
import type { App } from "nanocode-ts/cloudflare";
import * as Objects from "nanocode-ts/cloudflare/objects";
import { active } from "../internal/authority.ts";
import { Feed, liveQuery } from "../internal/feed.ts";
import { generationHeader, noGeneration } from "../internal/generation.ts";
import {
  startedAs,
  type Answer,
  type Operation,
  type Result,
  type Started,
} from "../internal/sessionState.ts";
import { generationOf, index, type Append } from "../internal/splitIndex.ts";

const { AgentSession: Base } = Objects.create<{
  RUNNER: Objects.Runner;
  AUTH?: App.PrivateBinding;
}>({
  active,
  activeCacheMs: 0,
  hands: "attached",
  runner: (env) => env.RUNNER,
});

// The SDK detects a published override when it creates the object. This keeps
// warm runners publishing even while SSE readers disconnect and reattach.
// As in nanocode-ts/bench/resume/worker.ts, the hook is absent from Objects' types.
type Published = (scope: string, events: Contracts.LoggedEvent[], bytes: number[]) => void;
const publish = (Base.prototype as unknown as { published: Published }).published;

type Checked = { generation?: string };
type Admit = (request: Checked) => Promise<unknown>;
const { begin, enqueueSteer, cancelTurn } = Base.prototype as unknown as Record<
  "begin" | "enqueueSteer" | "cancelTurn",
  Admit
>;
/** The SDK's own answer of a deleted session. */
const gone = { kind: "deleted" };

export class AgentSession extends Base {
  readonly #feed = new Feed();
  published(...[scope, events, bytes]: Parameters<Published>) {
    publish.call(this, scope, scope === "owner" ? this.#feed.add(events) : events, bytes);
  }

  // The SDK counts leases from 1 and forgets the count when a session is deleted.
  // Its sandbox caches files by object and lease, so a session that reuses the key
  // could read the deleted one's. Counting from the clock never repeats a lease.
  async begin(request: Checked) {
    if (this.alchemyReplaced(request.generation)) return gone;
    const { deleted, metadata } = this as unknown as {
      deleted: boolean;
      metadata: { insert(key: string, value: string): void };
    };
    if (!deleted) metadata.insert("runner_epoch", String(Date.now()));
    return begin.call(this, request);
  }

  async enqueueSteer(request: Checked) {
    if (this.alchemyReplaced(request.generation)) return gone;
    // The SDK accepts a steer for an idle session, and runs it when its recovery alarm
    // fires 30 seconds later. This is its own answer when no turn takes steering, after
    // which the message is sent as a turn and runs at once.
    const session = this.#workspaceLease();
    if (!session.deleted && !session.describeRead({ scope: "owner" }).lease_fresh)
      return { accepted: false, running: false };
    return enqueueSteer.call(this, request);
  }
  async cancelTurn(request: Checked) {
    return this.alchemyReplaced(request.generation) ? gone : cancelTurn.call(this, request);
  }
  override async fetch(request: Request) {
    if (this.alchemyReplaced(request.headers.get(generationHeader) ?? undefined))
      return Response.json({ error: "session deleted" }, { status: 410 });
    // The runner of a custom Split forwards this native route, once it let the caller in.
    const { pathname, search } = new URL(request.url);
    if (pathname === "/internal/metrics" && search === liveQuery && !this.#workspaceLease().deleted)
      return Response.json(this.#feed.read());
    if (pathname !== "/internal/control") return super.fetch!(request);
    // A runner that goes on with a session it held opens a new control socket, and can't close
    // the one of the request before. Left open, that would take the cancel of the new turn too,
    // in a request that can't stop it.
    const previous = this.state.getWebSockets("control");
    const response = await super.fetch!(request);
    if (response.status === 101)
      for (const socket of previous) socket.close(1000, "Control socket replaced");
    return response;
  }
  /** Whether the session of this generation, if one is given, is not here any more. */
  alchemyReplaced(generation: string | undefined) {
    return (
      generation !== undefined &&
      (this.#workspaceLease().deleted || generationOf(this.storage) !== generation)
    );
  }

  private readonly state: NativeDurableObjectState;
  private readonly storage: NativeDurableObjectState["storage"];
  constructor(...args: ConstructorParameters<typeof Base>) {
    super(...args);
    this.state = args[0] as NativeDurableObjectState;
    this.storage = this.state.storage;
  }
  async alchemyResetDeleted() {
    // The pinned SDK keeps a tombstone in memory after deleting all storage.
    // Discard that instance only after deleteSession has evicted the runner.
    if (this.#workspaceLease().deleted) this.state.abort("Nanocode session deleted");
  }
  /**
   * Start the session as `actor`, or say whether it already acts as them. One that
   * ran before it had to act as someone is `Outdated`: its transcript is not theirs.
   */
  async alchemyStart(actor: Record<string, unknown>, model: string): Promise<Started> {
    return this.storage.transaction(async (tx) => {
      const current = await tx.get<string>("alchemy:actor");
      if (current !== undefined) return startedAs(JSON.parse(current), actor);
      if (await this.alchemyExists()) return "Outdated";
      await tx.put("alchemy:actor", JSON.stringify(actor));
      await tx.put("alchemy:model", model);
      return "Started";
    });
  }
  /** The session's generation, if it acts as `actor`. */
  async alchemyActing(actor: Record<string, unknown>) {
    return sameValue(await this.alchemyActor(), actor) ? generationOf(this.storage) : undefined;
  }
  // A tool call can outlive its session. It must not reach a session that reuses the key.
  #requireSession(sessionId: string | undefined) {
    if (sessionId === undefined) return;
    const session = this.#workspaceLease();
    if (session.deleted || session.describeRead({ scope: "owner" }).session_id !== sessionId)
      throw new Error("Nanocode session was deleted");
  }
  async alchemyActor(sessionId?: string): Promise<Record<string, unknown> | undefined> {
    this.#requireSession(sessionId);
    const actor = await this.storage.get<string>("alchemy:actor");
    return actor === undefined ? undefined : JSON.parse(actor);
  }
  // Nanocode 1.0 does not expose lease metadata on Objects.SessionObject.
  // Keep the SDK adapter here and fail closed when a restarted object has no lease.
  #workspaceLease() {
    return this as unknown as {
      leaseEpoch: number;
      deleted: boolean;
      describeRead(request: { scope: string }): {
        lease_fresh: boolean;
        metadata: Record<string, string>;
        session_id?: string;
      };
    };
  }
  /**
   * The generation a delete is for, or undefined if it was meant for one that is gone.
   * With `external` sandboxes, also refuse new ones for the session and return its id to
   * remove the one it has. The mark goes with the object's storage once the session is deleted.
   */
  async alchemyDeleting(generation: string | undefined, external: boolean) {
    if (this.alchemyReplaced(generation)) return;
    const { deleted } = this.#workspaceLease();
    const current = deleted ? noGeneration : generationOf(this.storage);
    const id = external ? await this.alchemySessionId() : undefined;
    if (id !== undefined) await this.storage.put("alchemy:deleting", id);
    return { generation: current, session_id: id };
  }
  /** Whether a session was deleted, or its delete has begun. */
  async alchemyDeleted(sessionId: string) {
    const deleting = await this.storage.get<string>("alchemy:deleting");
    return deleting === sessionId || (await this.alchemySessionId()) !== sessionId;
  }
  async alchemySessionId() {
    const session = this.#workspaceLease();
    return session.deleted ? undefined : session.describeRead({ scope: "owner" }).session_id;
  }
  /** Whether the session was started, ran a turn a native client sent, or has state. */
  async alchemyExists() {
    if (this.#workspaceLease().deleted) return false;
    return (
      (await this.storage.get("alchemy:model")) !== undefined ||
      (await this.alchemySessionId()) !== undefined ||
      (await this.storage.list({ prefix: "alchemy:state:", limit: 1 })).size > 0
    );
  }
  async alchemyWorkspace(sessionId: string) {
    if ((await this.storage.get("alchemy:deleting")) === sessionId)
      throw new Error("Nanocode session was deleted");
    // The pinned SDK owns the lease. Its sandbox checks this epoch on SQL writes.
    const session = this.#workspaceLease();
    const meta = session.describeRead({ scope: "owner" });
    if (session.deleted || !meta.lease_fresh || meta.session_id !== sessionId)
      throw new Error("Inactive Nanocode workspace");
    return session.leaseEpoch;
  }
  // Backs the runner's Contracts.McpStore. Each listing key has its own object.
  async alchemyMcpGet() {
    const entry = await this.storage.get<{ value: string; expires: number }>("alchemy:mcp");
    if (!entry || entry.expires > Date.now()) return entry?.value;
    await this.storage.delete("alchemy:mcp");
  }
  async alchemyMcpPut(value: string, ttlMs: number) {
    await this.storage.put("alchemy:mcp", { value, expires: Date.now() + ttlMs });
  }
  async alchemyIndex(page?: Append) {
    return index(this.storage, this.#feed, page);
  }
  async alchemyState(action: Operation, sessionId?: string): Promise<Result> {
    return this.#state(action, () => this.#requireSession(sessionId));
  }
  /**
   * State for the runner, on the session of `generation` if given. Undefined once
   * another session took its key. `model` is what a first turn that named none runs on.
   */
  async alchemyAnswer(
    action: Operation,
    model: string,
    generation?: string,
  ): Promise<Answer | undefined> {
    let current: string | undefined;
    let replaced = false;
    const result = await this.#state(
      action,
      () => {
        replaced = this.alchemyReplaced(generation);
        if (!replaced) current = generationOf(this.storage);
        return !replaced;
      },
      model,
    );
    return replaced ? undefined : { result, generation: current };
  }
  async #state(action: Operation, check: () => boolean | void, implicit?: string): Promise<Result> {
    const key =
      action.op === "get" || action.op === "put" || action.op === "swap"
        ? "alchemy:state:" + action.name
        : "alchemy:model";
    return this.storage.transaction(async (tx) => {
      if (check() === false) return;
      // Nanocode binds the model at a session's first turn, whoever sent it, also when
      // that turn named none. The stored choice counts only until then.
      const metadata =
        key === "alchemy:model"
          ? this.#workspaceLease().describeRead({ scope: "owner" }).metadata
          : {};
      const bound = metadata.model ?? (Object.keys(metadata).length > 0 ? implicit : undefined);
      const current = bound ?? (await tx.get<string>(key));
      switch (action.op) {
        case "model":
        case "get":
          return current;
        case "select":
          if (current === undefined) await tx.put(key, action.model);
          return {
            model: current ?? action.model,
            bound: bound !== undefined,
            implicit: bound !== undefined && metadata.model === undefined,
          };
        case "swap":
          if (current !== action.expected) return false;
          await tx.put(key, action.value);
          return true;
        case "put":
          await tx.put(key, action.value);
          return true;
      }
    });
  }
}

export default {
  fetch: () => new Response(null, { status: 404 }),
};
