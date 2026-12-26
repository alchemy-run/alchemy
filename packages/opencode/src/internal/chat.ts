/**
 * Answers an OpenAI chat-completions request with an Effect AI
 * `LanguageModel`. OpenCode's requests arrive in that format; tool calls
 * are returned to OpenCode, which runs them itself.
 *
 * @internal
 */
import type { ModelOptions } from "@alchemy.run/ai/Model";
import { cacheBreakpoint } from "@alchemy.run/ai/PromptCache";
import {
  CurrentRoundSettings,
  isReasoningLevel,
  maxTokensOf,
  type RoundSettings,
} from "@alchemy.run/ai/RoundSettings";
import {
  Tool as AiTool,
  type LanguageModel,
  type Prompt,
  type Response,
  type Toolkit,
} from "effect/ai";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

/** Where OpenCode ends a prefix it wants cached. */
interface CacheControl {
  readonly type: "ephemeral";
  readonly ttl?: string;
}

type ContentPart =
  | {
      readonly type: "text";
      readonly text: string;
      readonly cache_control?: CacheControl | null;
    }
  | { readonly type: "image_url"; readonly image_url: { readonly url: string } };

interface ChatMessage {
  readonly role: "system" | "developer" | "user" | "assistant" | "tool";
  readonly content?: string | ReadonlyArray<ContentPart> | null;
  readonly tool_calls?: ReadonlyArray<{
    readonly id: string;
    readonly function: { readonly name: string; readonly arguments: string };
  }>;
  readonly tool_call_id?: string;
}

/** The parts of a chat-completions request the harness reads. */
export interface ChatRequest {
  readonly model: string;
  readonly messages: ReadonlyArray<ChatMessage>;
  readonly tools?: ReadonlyArray<{
    readonly function: {
      readonly name: string;
      readonly description?: string;
      readonly parameters?: object;
    };
  }>;
  readonly tool_choice?:
    | "auto"
    | "none"
    | "required"
    | { readonly type: "function"; readonly function: { readonly name: string } };
  readonly max_completion_tokens?: number;
  readonly max_tokens?: number;
  readonly temperature?: number;
  readonly top_p?: number;
  readonly reasoning_effort?: string;
}

/** One answer, before it is written as a chat completion. */
export interface ChatReply {
  readonly content: string;
  readonly reasoning?: string;
  readonly toolCalls: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    /** The arguments as JSON text. */
    readonly arguments: string;
  }>;
  readonly finishReason: "stop" | "length" | "tool_calls";
  readonly usage: {
    /** Every input token, those read from and written to the cache included. */
    readonly input: number;
    readonly output: number;
    readonly cacheRead: number;
    readonly cacheWrite: number;
  };
}

const textOf = (content: ChatMessage["content"], separator = ""): string =>
  typeof content === "string"
    ? content
    : (content ?? []).map((part) => (part.type === "text" ? part.text : "")).join(separator);

/** The breakpoint OpenCode put on a text part, as provider options. */
const breakpointOf = (part: ContentPart | undefined): { options?: Prompt.ProviderOptions } => {
  if (part?.type !== "text" || part.cache_control == null) return {};
  const { ttl } = part.cache_control;
  return { options: cacheBreakpoint(ttl === "5m" || ttl === "1h" ? ttl : undefined) };
};

/** The last breakpoint in `content`, for content that becomes one piece of text. */
const lastBreakpointOf = (content: ChatMessage["content"]) =>
  typeof content === "string"
    ? {}
    : breakpointOf(
        (content ?? []).findLast((part) => part.type === "text" && part.cache_control != null),
      );

const parse = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
};

export const promptOf = (messages: ReadonlyArray<ChatMessage>): Prompt.RawInput => {
  const names = new Map<string, string>();
  const out: Array<Prompt.MessageEncoded> = [];
  for (const message of messages) {
    switch (message.role) {
      case "system":
      case "developer":
        // OpenCode sends its system prompt in parts only to mark them, and joins them by line itself otherwise.
        out.push({
          role: "system",
          content: textOf(message.content, "\n"),
          ...lastBreakpointOf(message.content),
        });
        break;
      case "user":
        out.push({
          role: "user",
          content:
            typeof message.content === "string"
              ? message.content
              : (message.content ?? []).flatMap((part): Array<Prompt.UserMessagePartEncoded> => {
                  if (part.type === "text") {
                    return [{ type: "text", text: part.text, ...breakpointOf(part) }];
                  }
                  const data = /^data:([^;,]+);base64,(.*)$/.exec(part.image_url.url);
                  return data === null
                    ? []
                    : [{ type: "file", mediaType: data[1]!, data: data[2]! }];
                }),
        });
        break;
      case "assistant": {
        const text = textOf(message.content);
        for (const call of message.tool_calls ?? []) names.set(call.id, call.function.name);
        out.push({
          role: "assistant",
          content: [
            ...(text.length > 0
              ? [{ type: "text" as const, text, ...lastBreakpointOf(message.content) }]
              : []),
            ...(message.tool_calls ?? []).map((call) => ({
              type: "tool-call" as const,
              id: call.id,
              name: call.function.name,
              params: parse(call.function.arguments),
            })),
          ],
        });
        break;
      }
      case "tool":
        out.push({
          role: "tool",
          content: [
            {
              type: "tool-result",
              id: message.tool_call_id ?? "",
              name: names.get(message.tool_call_id ?? "") ?? "tool",
              isFailure: false,
              result: textOf(message.content),
              ...lastBreakpointOf(message.content),
            },
          ],
        });
        break;
    }
  }
  // At its step limit OpenCode ends with an instruction in the assistant's
  // name. Claude refuses a conversation that ends with its own message.
  const last = messages.at(-1);
  if (last?.role === "assistant" && (last.tool_calls ?? []).length === 0) {
    out[out.length - 1] = {
      role: "user",
      content: [{ type: "text", text: textOf(last.content), ...lastBreakpointOf(last.content) }],
    };
  }
  return out;
};

/**
 * The tools OpenCode offers, as an Effect toolkit that is declared but never
 * run. They are not `strict`, as OpenCode's own providers send them: a
 * provider refuses a strict tool whose schema leaves anything open, as an MCP
 * server's may.
 */
const toolkitOf = (
  tools: NonNullable<ChatRequest["tools"]>,
): Toolkit.WithHandler<Record<string, AiTool.Any>> => ({
  tools: Object.fromEntries(
    tools.map((tool) => [
      tool.function.name,
      AiTool.dynamic(tool.function.name, {
        description: tool.function.description ?? tool.function.name,
        parameters: (tool.function.parameters ?? { type: "object", properties: {} }) as never,
      }).annotate(AiTool.Strict, false),
    ]),
  ) as Record<string, AiTool.Any>,
  handle: (() => Effect.die(new Error("OpenCode runs tool calls itself"))) as never,
});

/** What OpenCode asks of a request, as the model's Layer reads it. */
const settingsOf = (request: ChatRequest, limits: ModelOptions): RoundSettings => ({
  maxTokens: maxTokensOf(request.max_completion_tokens ?? request.max_tokens, limits),
  temperature: request.temperature,
  topP: request.top_p,
  reasoning: isReasoningLevel(request.reasoning_effort) ? request.reasoning_effort : undefined,
});

const toolChoiceOf = ({ tool_choice = "auto" }: ChatRequest) =>
  typeof tool_choice === "string" ? tool_choice : { tool: tool_choice.function.name };

/** What the model wrote since the last one: a piece of its answer, or of its reasoning. */
export type ChatDelta = { readonly content: string } | { readonly reasoning: string };

/** Answer one request. `onDelta` is given each piece of the answer as the model writes it. */
export const complete = (
  languageModel: LanguageModel.LanguageModel,
  request: ChatRequest,
  onDelta?: (delta: ChatDelta) => void,
  limits: ModelOptions = {},
): Effect.Effect<ChatReply, unknown> =>
  Effect.suspend(() => {
    let content = "";
    let reasoning = "";
    const toolCalls: Array<ChatReply["toolCalls"][number]> = [];
    let reason: Response.FinishReason | undefined;
    let usage: ChatReply["usage"] = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    const onPart = (part: Response.StreamPartEncoded) =>
      Effect.suspend(() => {
        switch (part.type) {
          case "text-delta":
            content += part.delta;
            if (part.delta.length > 0) onDelta?.({ content: part.delta });
            return Effect.void;
          case "reasoning-delta":
            reasoning += part.delta;
            if (part.delta.length > 0) onDelta?.({ reasoning: part.delta });
            return Effect.void;
          case "tool-call":
            toolCalls.push({
              id: part.id,
              name: part.name,
              arguments: JSON.stringify(part.params ?? {}),
            });
            return Effect.void;
          case "finish": {
            const used = part.usage as Response.Usage;
            reason = part.reason;
            usage = {
              input: used.inputTokens.total ?? used.inputTokens.uncached ?? 0,
              output: used.outputTokens.total ?? 0,
              cacheRead: used.inputTokens.cacheRead ?? 0,
              cacheWrite: used.inputTokens.cacheWrite ?? 0,
            };
            return Effect.void;
          }
          case "error":
            return Effect.fail(part.error);
          default:
            return Effect.void;
        }
      });
    // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- tool calls are not resolved here, so the toolkit's handlers are never needed
    const stream = languageModel
      .streamText({
        prompt: promptOf(request.messages),
        toolkit: toolkitOf(request.tools ?? []),
        toolChoice: toolChoiceOf(request),
        disableToolCallResolution: true,
        toolCallValidation: "deferred",
      })
      .pipe(
        Stream.runForEach((part) => onPart(part as unknown as Response.StreamPartEncoded)),
        Effect.provideService(CurrentRoundSettings, settingsOf(request, limits)),
      ) as Effect.Effect<void, unknown>;
    return Effect.map(stream, (): ChatReply => ({
      content,
      ...(reasoning.length > 0 ? { reasoning } : {}),
      toolCalls,
      finishReason: toolCalls.length > 0 ? "tool_calls" : reason === "length" ? "length" : "stop",
      usage,
    }));
  });

/** `usage` as a chat completion reports it. */
const usageOf = ({ input, output, cacheRead, cacheWrite }: ChatReply["usage"]) => ({
  prompt_tokens: input,
  completion_tokens: output,
  total_tokens: input + output,
  prompt_tokens_details: { cached_tokens: cacheRead, cache_write_tokens: cacheWrite },
});

/** `reply` as the chat completion `request` asked for: one JSON body, or a stream of chunks. */
export const chatResponse = (
  request: ChatRequest & { readonly stream?: boolean },
  reply: ChatReply,
): globalThis.Response => {
  const id = `chatcmpl-${crypto.randomUUID()}`;
  const created = Math.floor(Date.now() / 1000);
  const calls = reply.toolCalls.map((call, index) => ({
    index,
    id: call.id,
    type: "function",
    function: { name: call.name, arguments: call.arguments },
  }));
  const usage = usageOf(reply.usage);
  if (request.stream !== true) {
    return globalThis.Response.json({
      id,
      object: "chat.completion",
      created,
      model: request.model,
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: reply.content,
            ...(reply.reasoning !== undefined ? { reasoning_content: reply.reasoning } : {}),
            ...(calls.length > 0 ? { tool_calls: calls.map(({ index: _, ...call }) => call) } : {}),
          },
          finish_reason: reply.finishReason,
        },
      ],
      usage,
    });
  }
  const chunk = (choices: ReadonlyArray<unknown>, extra: object = {}) =>
    `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model: request.model, choices, ...extra })}\n\n`;
  const delta = (value: object, finish: string | null = null) =>
    chunk([{ index: 0, delta: value, finish_reason: finish }]);
  return new globalThis.Response(
    [
      delta({ role: "assistant", content: "" }),
      reply.reasoning !== undefined ? delta({ reasoning_content: reply.reasoning }) : "",
      reply.content.length > 0 ? delta({ content: reply.content }) : "",
      calls.length > 0 ? delta({ tool_calls: calls }) : "",
      delta({}, reply.finishReason),
      chunk([], { usage }),
      "data: [DONE]\n\n",
    ].join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
};

/**
 * Answer a request that asked for a stream with each piece of the answer as
 * the model writes it, so OpenCode has the answer so far and not only all of
 * it. `run` answers the request and is given what to call with each piece.
 *
 * A request that fails before the model wrote anything is answered `500`,
 * as one that did not ask for a stream is. One that fails later has begun
 * its answer: the stream carries the error, and ends.
 */
export const chatStream = (
  request: ChatRequest,
  run: (
    onDelta: (delta: ChatDelta) => void,
  ) => Promise<{ readonly reply: ChatReply } | { readonly error: string }>,
): Promise<globalThis.Response> =>
  new Promise((resolve) => {
    const id = `chatcmpl-${crypto.randomUUID()}`;
    const created = Math.floor(Date.now() / 1000);
    const encoder = new TextEncoder();
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start: (given) => {
        controller = given;
      },
    });
    const send = (data: object | "[DONE]") =>
      controller.enqueue(
        encoder.encode(`data: ${data === "[DONE]" ? data : JSON.stringify(data)}\n\n`),
      );
    const chunk = (choices: ReadonlyArray<unknown>, extra: object = {}) =>
      send({
        id,
        object: "chat.completion.chunk",
        created,
        model: request.model,
        choices,
        ...extra,
      });
    const delta = (value: object, finish: string | null = null) =>
      chunk([{ index: 0, delta: value, finish_reason: finish }]);
    let begun = false;
    /** Answer the request, once: what follows is its body. */
    const begin = () => {
      if (begun) return;
      begun = true;
      delta({ role: "assistant", content: "" });
      resolve(new globalThis.Response(body, { headers: { "content-type": "text/event-stream" } }));
    };
    const error = (message: string) => ({ error: { message, type: "server_error" } });
    void run((piece) => {
      begin();
      delta(
        "content" in piece ? { content: piece.content } : { reasoning_content: piece.reasoning },
      );
    }).then(
      (outcome) => {
        if ("error" in outcome) {
          if (!begun)
            return resolve(globalThis.Response.json(error(outcome.error), { status: 500 }));
          send(error(outcome.error));
          return controller.close();
        }
        begin();
        const { reply } = outcome;
        if (reply.toolCalls.length > 0) {
          delta({
            tool_calls: reply.toolCalls.map((call, index) => ({
              index,
              id: call.id,
              type: "function",
              function: { name: call.name, arguments: call.arguments },
            })),
          });
        }
        delta({}, reply.finishReason);
        chunk([], { usage: usageOf(reply.usage) });
        send("[DONE]");
        controller.close();
      },
      (cause: unknown) => {
        const message = cause instanceof Error ? cause.message : String(cause);
        if (!begun) return resolve(globalThis.Response.json(error(message), { status: 500 }));
        send(error(message));
        controller.close();
      },
    );
  });
