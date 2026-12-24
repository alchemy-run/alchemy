import type { SessionEntry } from "@alchemy.run/ai/Session";
import { stableValue } from "alchemy/Util/stable";
import type { Contracts } from "nanocode-ts";
import type { store } from "./store.ts";

type Calls = ReturnType<ReturnType<typeof store>["tables"]>["calls"];
type Tools = NonNullable<Contracts.RuntimeOptions["tools"]>;
type Dispatch = Contracts.RuntimeOptions["dispatch"];
type Text = { type: string; text?: string };
type Block = { type: string; tool_use_id: string; content: unknown; is_error?: boolean };
type Output = { type: string; call_id: string; output: unknown };
type GoogleCall = { id?: string; name: string; args?: unknown };
type GoogleResult = { id?: string; name: string; response: { error?: string; output?: string } };
type Body = {
  messages?: Array<{ role: string; content: string | Block[] }>;
  input?: string | Output[];
  contents?: Array<{
    parts?: Array<{ functionCall?: GoogleCall; functionResponse?: GoogleResult }>;
  }>;
};

/** Whether a Code Mode cell ran this call. */
const inCell = (id: string) => /\/code-\d+$/.test(id);

// A compacted conversation cannot be aligned safely when Gemini omits IDs.
function googleIds(
  calls: GoogleCall[],
  results: GoogleResult[],
  logged: Array<{ id: string; name: string; input: unknown }>,
) {
  const ids = results.map((result) => result.id);
  if (calls.length !== results.length || logged.length !== calls.length) return ids;
  for (const [i, log] of logged.entries()) {
    const call = calls[i]!;
    const result = results[i]!;
    if (
      log.name !== call.name ||
      log.name !== result.name ||
      (call.id !== undefined && call.id !== log.id) ||
      (result.id !== undefined && result.id !== log.id) ||
      JSON.stringify(stableValue(log.input)) !== JSON.stringify(stableValue(call.args ?? {}))
    )
      return ids;
  }
  return logged.map((log) => log.id);
}

// GateLog can settle a crashed call without invoking tool_recover, and settles
// a crashed write inside a Code Mode cell as unknown without asking the host.
// Reconcile only journaled calls from a previous runtime: a top-level call by
// its result's ID, a nested call by the ID of the cell that ran it.
export async function recoverCalls(
  calls: Calls,
  recover: NonNullable<Tools["recover"]>,
  tools: Tools,
  specs: Contracts.HostTool[],
  active: () => string | undefined,
  uncertain: ReadonlySet<string>,
  dispatch: Dispatch,
  history: () => Promise<SessionEntry[]>,
): Promise<Pick<Contracts.RuntimeOptions, "dispatch" | "tools">> {
  const prior = new Map((await calls.list()).map((call) => [call.context.call_id, call]));
  const external = new Set(specs.filter((s) => s.effect === "external").map((s) => s.name));
  return {
    tools: {
      recover,
      async call(name, input, signal, context) {
        const turn = active();
        if (!turn || !external.has(name)) return tools.call(name, input, signal, context);
        if (!(await calls.begin(turn, name, context))) {
          signal.throwIfAborted();
          const receipt =
            prior.get(context.call_id)?.receipt ?? (await recover(name, signal, context));
          if (receipt === undefined) throw new Error("Tool already dispatched, outcome unknown");
          return receipt;
        }
        try {
          return await tools.call(name, input, signal, context);
        } catch (error) {
          if (!signal.aborted) await calls.failed(context.call_id);
          throw error;
        }
      },
    },
    dispatch: async (request, signal, timing) => {
      if (!prior.size || request.provider === null) return dispatch(request, signal, timing);
      const body: Body = await new Response(
        request.body instanceof Uint8Array ? request.body.slice() : request.body,
      ).json();
      const resolve = async (id: string) => {
        const call = prior.get(id);
        if (!call) return;
        if (call.receipt !== undefined) return call.receipt;
        signal.throwIfAborted();
        const result = await recover(call.name, signal, call.context);
        if (result === undefined) {
          prior.delete(id);
          return;
        }
        const receipt = typeof result === "string" ? result : JSON.stringify(result);
        await calls.receipt(id, receipt);
        call.receipt = receipt;
        return receipt;
      };
      // A cell's output is its script's, so the host cannot replace a nested
      // result inside it. Report each confirmed nested write after it instead.
      // Gemini's log leaves nested calls out, so skip only those logged as completed.
      let completed: Set<string> | undefined;
      const nested = async (cell: string) => {
        const notes: string[] = [];
        for (const call of prior.values()) {
          const id = call.context.call_id;
          if (!id.startsWith(cell + "/code-") || call.context.subagent) continue;
          if (call.receipt === undefined) {
            completed ??= new Set(
              (await history()).flatMap(({ item }) =>
                item.type === "tool" && !item.isError ? [item.callId] : [],
              ),
            );
            if (completed.has(id)) continue;
          }
          const receipt = await resolve(id);
          if (receipt !== undefined)
            notes.push(
              `The host confirmed that nested call ${id} (${call.name}) completed before the interruption. Its result: ${receipt}`,
            );
        }
        return notes.length ? notes.join("\n") : undefined;
      };
      const append = (content: unknown, note: string, type: string) =>
        typeof content === "string"
          ? content + "\n\n" + note
          : Array.isArray(content)
            ? [...(content as Text[]), { type, text: note }]
            : content;
      for (const message of body.messages ?? []) {
        if (message.role !== "user" || !Array.isArray(message.content)) continue;
        for (const block of message.content) {
          if (block.type !== "tool_result") continue;
          const note = await nested(block.tool_use_id);
          if (note !== undefined) block.content = append(block.content, note, "text");
          if (!block.is_error) continue;
          const receipt = await resolve(block.tool_use_id);
          if (receipt === undefined) continue;
          block.content = receipt;
          block.is_error = false;
        }
      }
      if (Array.isArray(body.input))
        for (const item of body.input) {
          if (item.type !== "function_call_output" && item.type !== "custom_tool_call_output")
            continue;
          const saved = prior.get(item.call_id)?.receipt;
          if (saved !== undefined) item.output = saved;
          else if (uncertain.has(item.call_id))
            item.output = (await resolve(item.call_id)) ?? item.output;
          const note = await nested(item.call_id);
          if (note !== undefined) item.output = append(item.output, note, "input_text");
        }
      if (body.contents) {
        const parts = body.contents.flatMap((content) => content.parts ?? []);
        const results = parts.flatMap((part) => part.functionResponse ?? []);
        const cells = [...prior.keys()].some(inCell);
        const names = new Set([...prior.values()].map((call) => call.name));
        const candidate = (result: GoogleResult) =>
          result.response.error !== undefined && names.has(result.name);
        let ids = results.map((result) => result.id);
        if (
          request.subagent === null &&
          results.some((result) => result.id === undefined && (cells || candidate(result)))
        )
          ids = googleIds(
            parts.flatMap((part) => part.functionCall ?? []),
            results,
            (await history()).flatMap(({ item }) =>
              item.type === "assistant" ? item.toolCalls.filter((call) => !inCell(call.id)) : [],
            ),
          );
        for (const [i, result] of results.entries()) {
          const id = ids[i];
          if (!id) continue;
          const note = await nested(id);
          if (note !== undefined) {
            const { response } = result;
            if (response.error !== undefined) response.error += "\n\n" + note;
            else response.output = response.output ? response.output + "\n\n" + note : note;
          }
          if (!candidate(result) || prior.get(id)?.name !== result.name) continue;
          const receipt = await resolve(id);
          if (receipt !== undefined) result.response = { output: receipt };
        }
      }
      const bytes = new TextEncoder().encode(JSON.stringify(body));
      const headers = request.headers.filter(([name]) => name.toLowerCase() !== "content-length");
      return dispatch({ ...request, headers, body: bytes, length: bytes.length }, signal, timing);
    },
  };
}
