import type { Stored } from "@alchemy.run/ai/Middleware";
import type { ModelOptions, ModelService } from "@alchemy.run/ai/Model";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { messageOf } from "alchemy/Util/error";
import { AiError, LanguageModel, type Prompt, Tool, type Toolkit } from "effect/ai";
import * as Cause from "effect/Cause";
import { SecureRandom } from "effect/crypto";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { type ConvertPdf, PdfConversionError, type PdfPages } from "./pdfPages.ts";

/** The tokens a session on an Effect model may use, with the defaults `AI.ModelOptions` names. */
export const limitsOf = ({ maxTokens = 8192, contextWindow = 128_000 }: ModelOptions) => ({
  maxTokens,
  contextWindow,
});

type Block =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string }
  | { type: "image"; source: { type: "base64"; media_type: string; data: string } }
  | {
      type: "document";
      source: { type: "base64"; media_type: string; data: string };
      title?: string | null;
    }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; tool_use_id: string; content: string | Block[]; is_error?: boolean };
interface RequestBody {
  model: string;
  system?: string | Block[];
  tools?: { name: string; description?: string; input_schema: Record<string, unknown> }[];
  messages: Array<{ role: "user" | "system" | "assistant"; content: string | Block[] }>;
}

const text = (content: string | Block[]) =>
  typeof content === "string"
    ? content
    : content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");

interface Accepts {
  readonly images: boolean;
  readonly pdfs: boolean;
}

const noImages = "[Image omitted. This model does not accept images.]";

const unconverted: ConvertPdf = () =>
  Effect.fail(new PdfConversionError({ message: "no PDF converter is bound to this agent" }));

/** How the pages of a PDF follow. Only its first ones have an image, see `limits`. */
const follows = (pages: PdfPages["pages"]) => {
  const images = pages.filter((page) => page.image).length;
  if (images === 0) return "the text of each page follows.";
  if (images === pages.length) return "each page follows as text and an image.";
  return `each page follows as text, and the first ${images} also as an image. The images of the others are omitted.`;
};

/** A PDF for a model without `pdfs`: its pages' text, and their images when the model takes images. */
const pdfParts = (
  name: string,
  { pageCount, pages }: PdfPages,
): Prompt.UserMessagePartEncoded[] => [
  {
    type: "text",
    text: `[${name}: ${pageCount} pages. This model does not accept PDFs, so ${follows(pages)}]`,
  },
  ...pages.flatMap(({ text, image }, index): Prompt.UserMessagePartEncoded[] => [
    { type: "text", text: `--- Page ${index + 1} ---\n${text.trim() || "(no text)"}` },
    ...(image ? [{ type: "file" as const, mediaType: "image/png", data: image }] : []),
  ]),
  ...(pages.length < pageCount
    ? [{ type: "text" as const, text: `[Pages ${pages.length + 1} to ${pageCount} omitted.]` }]
    : []),
];

const promptOf = (request: RequestBody, accepts: Accepts, convert: ConvertPdf) =>
  Effect.gen(function* () {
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
          if (block.type === "thinking") parts.push({ type: "reasoning", text: block.thinking });
          if (block.type === "tool_use") {
            names.set(block.id, block.name);
            parts.push({ type: "tool-call", id: block.id, name: block.name, params: block.input });
          }
        }
        if (parts.length) messages.push({ role, content: parts });
        continue;
      }
      const parts: Prompt.UserMessagePartEncoded[] = [];
      const attach = (block: Block) =>
        Effect.gen(function* () {
          if (block.type !== "image" && block.type !== "document") return;
          const { media_type, data } = block.source;
          if (block.type === "image" ? accepts.images : accepts.pdfs) {
            const fileName = (block.type === "document" && block.title) || undefined;
            parts.push({ type: "file", mediaType: media_type, data, fileName });
          } else if (block.type === "image") parts.push({ type: "text", text: noImages });
          else
            parts.push(
              ...(yield* convert(data, accepts.images).pipe(
                Effect.map((pages) => pdfParts(block.title || "PDF", pages)),
                Effect.catchTag("PdfConversionError", ({ message }) =>
                  Effect.succeed<Prompt.UserMessagePartEncoded[]>([
                    {
                      type: "text",
                      text: `[PDF omitted. This model does not accept PDFs: ${message}.]`,
                    },
                  ]),
                ),
              )),
            );
        });
      for (const block of content) {
        if (block.type === "text") parts.push(block);
        yield* attach(block);
        if (block.type === "tool_result") {
          if (Array.isArray(block.content)) yield* Effect.forEach(block.content, attach);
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
      if (parts.length) messages.push({ role, content: parts });
    }
    return messages;
  });

/**
 * The Anthropic stream error a failed model call ends its turn with. Nanocode retries
 * the retryable kinds and fails the turn on `invalid_request_error`, so only a failure
 * the model provider marks retryable is retried.
 */
const streamError = (error: unknown) => {
  const reason = AiError.isAiError(error)
    ? error.reason
    : AiError.isAiErrorReason(error)
      ? error
      : undefined;
  return {
    type:
      reason?._tag === "RateLimitError"
        ? "rate_limit_error"
        : reason?.isRetryable
          ? "api_error"
          : "invalid_request_error",
    message: messageOf(error),
  };
};

export const messagesStream = (
  model: ModelService,
  acting: Stored | undefined,
  request: RequestBody,
  signal: AbortSignal,
  convert: ConvertPdf = unconverted,
) =>
  Effect.gen(function* () {
    if (signal.aborted) return yield* Effect.interrupt;
    const context = yield* Effect.context<RuntimeContext>();
    const frames = Stream.callback<Uint8Array, unknown, RuntimeContext>(
      (queue) =>
        Effect.gen(function* () {
          const encoder = new TextEncoder();
          const emit = (type: string, data: object = {}) =>
            Queue.offer(
              queue,
              encoder.encode(
                "event: " + type + "\ndata: " + JSON.stringify({ type, ...data }) + "\n\n",
              ),
            );
          const accepts = {
            images: model.options.images === true,
            pdfs: model.options.pdfs === true,
          };
          const exit = yield* writeMessages(emit, request, accepts, convert).pipe(
            Effect.provide(model.languageModel),
            model.round(acting),
            Effect.exit,
          );
          if (Exit.isSuccess(exit)) {
            yield* emit("message_delta", exit.value);
            yield* emit("message_stop");
          } else if (Cause.hasInterruptsOnly(exit.cause))
            return yield* Effect.failCause(exit.cause);
          else yield* emit("error", { error: exit.cause.pipe(Cause.squash, streamError) });
          yield* Queue.end(queue);
        }),
      { bufferSize: 1 },
    );
    return new Response(Stream.toReadableStreamWith(frames, context, { signal }), {
      headers: { "content-type": "text/event-stream" },
    });
  });

/** A Nanocode tool, offered to the model without a strict schema: Nanocode's tool schemas
 * leave optional properties out of `required`, which a strict OpenAI function refuses. */
const tool = ({ name, description, input_schema }: NonNullable<RequestBody["tools"]>[number]) =>
  Tool.dynamic(name, { description, parameters: input_schema }).annotate(Tool.Strict, false);

const writeMessages = (
  emit: (type: string, data: object) => Effect.Effect<boolean>,
  request: RequestBody,
  accepts: Accepts,
  convert: ConvertPdf,
) =>
  Effect.gen(function* () {
    const prompt = yield* promptOf(request, accepts, convert);
    const lm = yield* LanguageModel.LanguageModel;
    const toolkit: Toolkit.WithHandler<Record<string, ReturnType<typeof tool>>> = {
      tools: Object.fromEntries((request.tools ?? []).map((t) => [t.name, tool(t)])),
      handle: () => Effect.die("Nanocode executes tools"),
    };
    yield* emit("message_start", {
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
      writing: "text" | "thinking" | undefined,
      finished = false,
      reason = "end_turn",
      usage = {
        input_tokens: 0,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
        output_tokens: 0,
      };
    const stop = Effect.gen(function* () {
      if (writing) {
        yield* emit("content_block_stop", { index: index++ });
        writing = undefined;
      }
    });
    yield* lm
      .streamText({
        prompt,
        toolkit,
        disableToolCallResolution: true,
        toolCallValidation: "deferred",
      })
      .pipe(
        Stream.runForEach((part) =>
          Effect.gen(function* () {
            switch (part.type) {
              case "reasoning-delta":
              case "text-delta": {
                const kind = part.type === "text-delta" ? "text" : "thinking";
                if (writing !== kind) {
                  yield* stop;
                  yield* emit("content_block_start", {
                    index,
                    content_block: { type: kind, [kind]: "" },
                  });
                  writing = kind;
                }
                yield* emit("content_block_delta", {
                  index,
                  delta: { type: kind + "_delta", [kind]: part.delta },
                });
                break;
              }
              case "text-end":
              case "reasoning-end":
                yield* stop;
                break;
              case "tool-call":
                yield* stop;
                yield* emit("content_block_start", {
                  index,
                  content_block: { type: "tool_use", id: part.id, name: part.name, input: {} },
                });
                yield* emit("content_block_delta", {
                  index,
                  delta: { type: "input_json_delta", partial_json: JSON.stringify(part.params) },
                });
                yield* emit("content_block_stop", { index: index++ });
                reason = "tool_use";
                break;
              case "finish": {
                finished = true;
                const {
                  total,
                  uncached = 0,
                  cacheRead = 0,
                  cacheWrite = 0,
                } = part.usage.inputTokens;
                // This protocol counts cached tokens apart from the input. Providers
                // differ on whether `uncached` holds the cache writes, so use the total.
                usage = {
                  input_tokens:
                    total === undefined ? uncached : Math.max(0, total - cacheRead - cacheWrite),
                  cache_read_input_tokens: cacheRead,
                  cache_creation_input_tokens: cacheWrite,
                  output_tokens: part.usage.outputTokens.total ?? 0,
                };
                if (part.reason === "length") reason = "max_tokens";
                // What was written before is not an answer.
                if (part.reason === "content-filter")
                  return yield* AiError.ContentPolicyError.make({
                    description: "The model provider's content filter stopped the answer",
                  });
                if (part.reason === "error")
                  return yield* AiError.InternalProviderError.make({
                    description: "The model provider failed before the answer was complete",
                  });
                break;
              }
              case "error":
                return yield* Effect.fail(part.error);
            }
          }),
        ),
      );
    // The provider was cut off: what was written before is not an answer.
    if (!finished)
      return yield* AiError.InternalProviderError.make({
        description: "The model stream ended without a finish part",
      });
    yield* stop;
    return {
      delta: { stop_reason: reason },
      usage,
    };
  });
