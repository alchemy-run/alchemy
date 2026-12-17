import type { Stored } from "@alchemy.run/ai/Middleware";
import type { ModelService } from "@alchemy.run/ai/Model";
import { LanguageModel, type Prompt, Tool, type Toolkit } from "effect/ai";
import { SecureRandom } from "effect/crypto";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { Contracts } from "nanocode-ts";

type Block =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; tool_use_id: string; content: string | Block[]; is_error?: boolean };
interface RequestBody {
  model: string;
  system?: string | Block[];
  messages: Array<{ role: "user" | "system" | "assistant"; content: string | Block[] }>;
}

const text = (content: string | Block[]) =>
  typeof content === "string"
    ? content
    : content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");

function promptOf(request: RequestBody) {
  const messages: Prompt.MessageEncoded[] = [];
  const names = new Map<string, string>();
  if (request.system) messages.push({ role: "system", content: text(request.system) });
  for (const { role, content } of request.messages) {
    if (role === "system") {
      messages.push({ role, content: text(content) });
      continue;
    }
    if (typeof content === "string") {
      messages.push({ role, content });
      continue;
    }
    if (role === "assistant") {
      const parts: Prompt.AssistantMessagePartEncoded[] = [];
      for (const block of content) {
        if (block.type === "text") parts.push(block);
        if (block.type === "tool_use") {
          names.set(block.id, block.name);
          parts.push({ type: "tool-call", id: block.id, name: block.name, params: block.input });
        }
      }
      if (parts.length) messages.push({ role, content: parts });
      continue;
    }
    for (const block of content) {
      if (block.type === "text") messages.push({ role, content: block.text });
      if (block.type === "tool_result")
        messages.push({
          role: "tool",
          content: [
            {
              type: "tool-result",
              id: block.tool_use_id,
              name: names.get(block.tool_use_id) ?? "tool",
              result: text(block.content),
              isFailure: block.is_error ?? false,
            },
          ],
        });
    }
  }
  return messages;
}

export const messagesStream = (
  model: ModelService,
  acting: Stored | undefined,
  request: RequestBody,
  tools: Contracts.HostTool[],
  live: (text: string) => void,
) =>
  Effect.gen(function* () {
    const lm = yield* LanguageModel.LanguageModel;
    const toolkit: Toolkit.WithHandler<Record<string, ReturnType<typeof Tool.dynamic>>> = {
      tools: Object.fromEntries(
        tools.map((t) => [
          t.name,
          Tool.dynamic(t.name, { description: t.description, parameters: t.parameters }),
        ]),
      ),
      handle: () => Effect.die("Nanocode executes tools"),
    };
    const frames: string[] = [];
    const emit = (type: string, data: object = {}) =>
      frames.push("event: " + type + "\ndata: " + JSON.stringify({ type, ...data }) + "\n\n");
    emit("message_start", {
      message: {
        id: "msg_" + SecureRandom.uuidV4Unsafe(),
        type: "message",
        role: "assistant",
        model: request.model,
        content: [],
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    });
    let index = 0,
      partial = "",
      writing = false,
      reason = "end_turn",
      input_tokens = 0,
      output_tokens = 0;
    const stop = () => {
      if (writing) {
        emit("content_block_stop", { index: index++ });
        writing = false;
      }
    };
    yield* lm
      .streamText({
        prompt: promptOf(request),
        toolkit,
        disableToolCallResolution: true,
        toolCallValidation: "deferred",
      })
      .pipe(
        Stream.runForEach((part) =>
          Effect.gen(function* () {
            switch (part.type) {
              case "text-delta":
                if (!writing) {
                  emit("content_block_start", { index, content_block: { type: "text", text: "" } });
                  writing = true;
                }
                emit("content_block_delta", {
                  index,
                  delta: { type: "text_delta", text: part.delta },
                });
                partial += part.delta;
                live(partial);
                break;
              case "tool-call":
                stop();
                emit("content_block_start", {
                  index,
                  content_block: { type: "tool_use", id: part.id, name: part.name, input: {} },
                });
                emit("content_block_delta", {
                  index,
                  delta: { type: "input_json_delta", partial_json: JSON.stringify(part.params) },
                });
                emit("content_block_stop", { index: index++ });
                reason = "tool_use";
                break;
              case "finish":
                input_tokens = part.usage.inputTokens.total ?? 0;
                output_tokens = part.usage.outputTokens.total ?? 0;
                if (part.reason === "length") reason = "max_tokens";
                break;
              case "error":
                return yield* Effect.fail(part.error);
            }
          }),
        ),
      );
    stop();
    emit("message_delta", {
      delta: { stop_reason: reason },
      usage: { input_tokens, output_tokens },
    });
    emit("message_stop");
    return new Response(frames.join(""), { headers: { "content-type": "text/event-stream" } });
  }).pipe(Effect.provide(model.languageModel), model.round(acting));
