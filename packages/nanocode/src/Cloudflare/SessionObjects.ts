import type { NativeDurableObjectState } from "alchemy/Workers/Workerd/DurableObjectState";
import type { App } from "nanocode-ts/cloudflare";
import * as Objects from "nanocode-ts/cloudflare/objects";
import { active } from "../internal/authority.ts";
import type { Operation } from "../internal/sessionState.ts";
import { index, type Append } from "../internal/splitIndex.ts";

const { AgentSession: Base } = Objects.create<{
  RUNNER: Objects.Runner;
  AUTH?: App.PrivateBinding;
}>({
  active,
  activeCacheMs: 0,
  hands: "attached",
  runner: (env) => env.RUNNER,
});

export class AgentSession extends Base {
  private readonly storage: NativeDurableObjectState["storage"];
  constructor(...args: ConstructorParameters<typeof Base>) {
    super(...args);
    this.storage = (args[0] as NativeDurableObjectState).storage;
  }
  async alchemyWorkspace(sessionId: string) {
    // The pinned SDK owns the lease. Its sandbox checks this epoch on SQL writes.
    const session = this as unknown as {
      leaseEpoch: number;
      deleted: boolean;
      describeRead(request: { scope: string }): { lease_fresh: boolean; session_id?: string };
    };
    const meta = session.describeRead({ scope: "owner" });
    if (session.deleted || !meta.lease_fresh || meta.session_id !== sessionId)
      throw new Error("Inactive Nanocode workspace");
    return session.leaseEpoch;
  }
  async alchemyIndex(page?: Append) {
    return index(this.storage, page);
  }
  async alchemyState(action: Operation) {
    const key =
      action.op === "get" || action.op === "put" || action.op === "swap"
        ? "alchemy:state:" + action.name
        : "alchemy:model";
    return this.storage.transaction(async (tx) => {
      const current = await tx.get<string>(key);
      switch (action.op) {
        case "model":
        case "get":
          return current;
        case "change":
          await tx.put(key, action.model);
          return action.model;
        case "select":
          if (current === undefined) await tx.put(key, action.model);
          return current ?? action.model;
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
