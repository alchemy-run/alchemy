import type { Contracts } from "nanocode-ts";
import type { store } from "./store.ts";

type Calls = ReturnType<ReturnType<typeof store>["tables"]>["calls"];
type Tools = NonNullable<Contracts.RuntimeOptions["tools"]>;
type Dispatch = Contracts.RuntimeOptions["dispatch"];
type Block = { type: string; tool_use_id: string; content: unknown; is_error?: boolean };
type Output = { type: string; call_id: string; output: unknown };
type GoogleResult = { id?: string; name: string; response: { error?: string; output?: string } };
type Body = {
  messages?: Array<{ role: string; content: string | Block[] }>;
  input?: string | Output[];
  contents?: Array<{ parts?: Array<{ functionResponse?: GoogleResult }> }>;
};

const unknown = "Tool execution interrupted by a host crash; outcome unknown.";

// GateLog 1.0 can settle a crashed call as unknown without invoking tool_recover.
// Match only the SDK's error in a tool result with a recorded call ID.
export async function recoverCalls(
  calls: Calls,
  recover: NonNullable<Tools["recover"]>,
  tools: Tools,
  specs: Contracts.HostTool[],
  active: () => string | undefined,
  dispatch: Dispatch,
): Promise<Pick<Contracts.RuntimeOptions, "dispatch" | "tools">> {
  const prior = new Map((await calls.list()).map((call) => [call.context.call_id, call]));
  const external = new Set(specs.filter((s) => s.effect === "external").map((s) => s.name));
  return {
    tools: {
      recover,
      async call(name, input, signal, context) {
        const turn = active();
        if (turn && external.has(name) && !(await calls.begin(turn, name, context))) {
          signal.throwIfAborted();
          const receipt =
            prior.get(context.call_id)?.receipt ?? (await recover(name, signal, context));
          if (receipt === undefined) throw new Error("Tool already dispatched, outcome unknown");
          return receipt;
        }
        return tools.call(name, input, signal, context);
      },
    },
    dispatch: async (request, signal, timing) => {
      if (!prior.size) return dispatch(request, signal, timing);
      const body: Body = await new Response(
        request.body instanceof Uint8Array ? request.body.slice() : request.body,
      ).json();
      const resolve = async (id: string, value: unknown) => {
        const call = prior.get(id);
        if (!call || !JSON.stringify(value ?? "").includes(unknown)) return;
        if (call.receipt !== undefined) return call.receipt;
        signal.throwIfAborted();
        const result = await recover(call.name, signal, call.context);
        if (result === undefined || typeof result === "symbol") return;
        const receipt = typeof result === "string" ? result : JSON.stringify(result);
        await calls.receipt(id, receipt);
        call.receipt = receipt;
        return receipt;
      };
      for (const message of body.messages ?? []) {
        if (message.role !== "user" || !Array.isArray(message.content)) continue;
        for (const block of message.content) {
          if (block.type !== "tool_result" || !block.is_error) continue;
          const receipt = await resolve(block.tool_use_id, block.content);
          if (receipt === undefined) continue;
          block.content = receipt;
          block.is_error = false;
        }
      }
      if (Array.isArray(body.input))
        for (const item of body.input) {
          if (item.type === "function_call_output")
            item.output = (await resolve(item.call_id, item.output)) ?? item.output;
        }
      for (const message of body.contents ?? [])
        for (const { functionResponse: result } of message.parts ?? []) {
          if (!result?.id || prior.get(result.id)?.name !== result.name) continue;
          const receipt = await resolve(result.id, result.response.error);
          if (receipt !== undefined) result.response = { output: receipt };
        }
      const bytes = new TextEncoder().encode(JSON.stringify(body));
      const headers = request.headers.filter(([name]) => name.toLowerCase() !== "content-length");
      return dispatch({ ...request, headers, body: bytes, length: bytes.length }, signal, timing);
    },
  };
}
