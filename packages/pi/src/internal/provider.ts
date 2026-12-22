/**
 * A pi-ai provider backed by an Effect AI `LanguageModel`: Pi's transcript
 * becomes an Effect `Prompt`, the model's stream parts become Pi's
 * assistant-message events. Tool calls are never resolved here; Pi runs
 * them as its own durable tasks.
 *
 * @internal
 */
import { ThinkingLevel, type ModelOptions } from "@alchemy.run/ai/Model";
import type {
  AssistantMessage,
  AssistantMessageEvent,
  Message,
  Model,
  Provider,
  SimpleStreamOptions,
  StopReason,
  TextContent,
  ThinkingContent,
  Tool as PiTool,
  ToolCall as PiToolCall,
  TranscriptContext,
  Usage,
} from "@earendil-works/pi-ai";
import { createProvider } from "@earendil-works/pi-ai/models";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { applyOpenRouterReportedCost } from "@earendil-works/pi-ai/utils/openrouter-cost";
import { getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { messageOf } from "alchemy/Util/error";
import {
  AiError,
  LanguageModel,
  Tool as AiTool,
  type Prompt,
  Response,
  type Toolkit,
} from "effect/ai";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { PiError } from "../Errors.ts";
import { ModelRequest } from "../ModelRequest.ts";

export const API = "alchemy-effect-ai";

/**
 * Runs one round through the model's middleware, as the session of the
 * round's Pi provider session id acts.
 */
export type RoundModel = (
  sessionId: string | undefined,
) => <A, E>(effect: Effect.Effect<A, E>) => Effect.Effect<A, unknown, RuntimeContext>;

/** Whether a hook refused the request sent with this signal (`Pi.stop`). */
export type Refused = (signal: AbortSignal | undefined) => boolean;

/** Runs the model's Effect where the harness was yielded. */
export type RunModel = <A, E>(
  effect: Effect.Effect<A, E, RuntimeContext>,
  signal: AbortSignal | undefined,
) => Promise<Exit.Exit<A, E>>;

const emptyUsage = (): Usage => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
});

// Effect allows omitted cost details and upstream totals. Pi uses null for both.
const decodeOpenRouter = Schema.decodeUnknownOption(
  Schema.Struct({
    usage: Schema.Struct({
      cost: Schema.Number,
      is_byok: Schema.Boolean,
      cost_details: Schema.NullOr(
        Schema.Struct({
          upstream_inference_cost: Schema.NullOr(Schema.Number).pipe(
            Schema.withDecodingDefaultKey(Effect.succeed(null)),
          ),
          upstream_inference_prompt_cost: Schema.Number,
          upstream_inference_completions_cost: Schema.Number,
        }),
      ).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
    }),
  }),
);

const usageOf = ({ usage, metadata }: Response.FinishPartEncoded): Usage => {
  const { total, uncached, cacheRead = 0, cacheWrite = 0 } = usage.inputTokens;
  // OpenAI and OpenRouter count cache writes as uncached, Anthropic does not, so
  // Pi's input comes from the total, which includes both for all of them.
  const input = total === undefined ? (uncached ?? 0) : Math.max(0, total - cacheRead - cacheWrite);
  const { total: output = 0, reasoning } = usage.outputTokens;
  const result: Usage = {
    ...emptyUsage(),
    input,
    output,
    cacheRead,
    cacheWrite,
    ...(reasoning !== undefined ? { reasoning } : {}),
    totalTokens: input + cacheRead + cacheWrite + output,
  };
  if (metadata?.openrouter != null) {
    const reported = decodeOpenRouter(metadata.openrouter);
    if (Option.isSome(reported)) applyOpenRouterReportedCost(result, reported.value.usage);
  }
  return result;
};

const stopOf = (
  reason: Response.FinishReason,
): Extract<StopReason, "stop" | "length" | "toolUse" | "error"> => {
  if (reason === "tool-calls") return "toolUse";
  if (reason === "length" || reason === "error") return reason;
  return "stop";
};

/**
 * Pi decides whether to retry from the error's text alone, and its patterns
 * miss some errors Effect knows are transient (an HTTP 529, a failure with no
 * status). They always match this sentence.
 */
const retryable = (message: string): string =>
  `${message.trimEnd().replace(/\.$/, "")}. Please retry your request.`;

const failureMessage = (cause: Cause.Cause<unknown>): string => {
  const error = Cause.squash(cause);
  if (!AiError.isAiError(error)) return messageOf(error);
  const reason = error.reason;
  const status = "http" in reason ? reason.http?.response?.status : undefined;
  const message = `${reason._tag}${status === undefined ? "" : ` (HTTP ${status})`}: ${reason.message}`;
  return error.isRetryable ? retryable(message) : message;
};

/** Pi's system prompt with the latest version of each named section. */
const systemOf = (messages: ReadonlyArray<Message>) => {
  const text: string[] = [];
  const sections = new Map<string, string>();
  for (const message of messages) {
    if (message.role !== "system") continue;
    const content =
      typeof message.content === "string"
        ? message.content
        : message.content.map((part) => part.text).join("");
    if (content.length > 0) text.push(content);
    for (const [name, section] of Object.entries(message.sections ?? {})) {
      if (section === null) sections.delete(name);
      else sections.set(name, section);
    }
  }
  return [...text, ...sections.values()].join("\n\n");
};

/**
 * Keyed by this provider's API name, so a signature written by another pi-ai
 * provider, or before metadata was kept, decodes to nothing.
 */
const signatureOf = (metadata: Response.ProviderMetadata): string =>
  JSON.stringify({ [API]: metadata });

const decodeSignature = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ [API]: Response.ProviderMetadata })),
);

const mergeMetadata = (
  current: Response.ProviderMetadata | undefined,
  next: Response.ProviderMetadata,
): Response.ProviderMetadata => {
  const merged = { ...current };
  for (const [provider, value] of Object.entries(next)) {
    const previous = merged[provider];
    merged[provider] =
      Predicate.isObject(previous) &&
      !Array.isArray(previous) &&
      Predicate.isObject(value) &&
      !Array.isArray(value)
        ? Object.assign({}, previous, value)
        : value;
  }
  return merged;
};

const optionsOf = (signature: string | undefined): { readonly options?: Prompt.ProviderOptions } =>
  Option.match(signature === undefined ? Option.none() : decodeSignature(signature), {
    onNone: () => ({}),
    onSome: (kept) => ({ options: kept[API] }),
  });

/**
 * Pi's messages as a prompt for `model`. Effect AI's tool results are JSON, so
 * the images of a round's results follow the last of them as one user
 * message, as Pi sends them to APIs whose results take text alone.
 */
export const promptOf = (
  messages: ReadonlyArray<Message>,
  model: Pick<Model<string>, "provider" | "input">,
): Prompt.RawInput => {
  const seesImages = model.input.includes("image");
  const images: Array<Prompt.FilePartEncoded> = [];
  const prompt = systemOf(messages);
  const out: Array<Prompt.MessageEncoded> = [];
  if (prompt.length > 0) out.push({ role: "system", content: prompt });
  const flushImages = () => {
    if (images.length === 0) return;
    out.push({
      role: "user",
      content: [{ type: "text", text: "Attached image(s) from tool result:" }, ...images.splice(0)],
    });
  };
  for (const message of messages) {
    // A system message is not in `out`, so it does not end a round's results.
    if (message.role !== "toolResult" && message.role !== "system") flushImages();
    switch (message.role) {
      case "system":
        break;
      case "user":
        out.push({
          role: "user",
          content:
            typeof message.content === "string"
              ? message.content
              : message.content.map((part) =>
                  part.type === "text"
                    ? { type: "text" as const, text: part.text }
                    : { type: "file" as const, mediaType: part.mimeType, data: part.data },
                ),
        });
        break;
      case "assistant": {
        const replay =
          message.api === API && message.provider === model.provider ? optionsOf : () => ({});
        out.push({
          role: "assistant",
          content: message.content.map((part) =>
            part.type === "text"
              ? { type: "text" as const, text: part.text, ...replay(part.textSignature) }
              : part.type === "thinking"
                ? {
                    type: "reasoning" as const,
                    text: part.thinking,
                    ...replay(part.thinkingSignature),
                  }
                : {
                    type: "tool-call" as const,
                    id: part.id,
                    name: part.name,
                    params: part.arguments,
                    ...replay(part.thoughtSignature),
                  },
          ),
        });
        break;
      }
      case "toolResult": {
        const text: Array<string> = [];
        for (const part of message.content) {
          if (part.type === "text") text.push(part.text);
          else if (!seesImages) text.push(`[image ${part.mimeType}]`);
          else images.push({ type: "file", mediaType: part.mimeType, data: part.data });
        }
        out.push({
          role: "tool",
          content: [
            {
              type: "tool-result",
              id: message.toolCallId,
              name: message.toolName,
              isFailure: message.isError,
              // Only images were left out, so a result without text had some.
              result:
                text.length === 0 && message.content.length > 0
                  ? "(see attached image)"
                  : text.join("\n"),
            },
          ],
        });
        break;
      }
    }
  }
  flushImages();
  return out;
};

const contentKeyOf = (part: Response.StreamPartEncoded): string | undefined => {
  switch (part.type) {
    case "text-start":
    case "text-delta":
    case "text-end":
      return `text:${part.id}`;
    case "reasoning-start":
    case "reasoning-delta":
    case "reasoning-end":
      return `thinking:${part.id}`;
    case "tool-params-start":
    case "tool-params-delta":
    case "tool-params-end":
    case "tool-call":
      return `tool:${part.id}`;
    default:
      return undefined;
  }
};

/** The tools Pi offers, as an Effect toolkit that is declared but never run. */
const toolkitOf = (
  tools: ReadonlyArray<PiTool>,
): Toolkit.WithHandler<Record<string, AiTool.Any>> => ({
  tools: Object.fromEntries(
    tools.map((tool) => [
      tool.name,
      AiTool.dynamic(tool.name, {
        description: tool.description,
        parameters: tool.parameters as never,
      }),
    ]),
  ) as Record<string, AiTool.Any>,
  handle: (() => Effect.die(new Error("Pi runs tool calls itself"))) as never,
});

export const makeAssistant = (
  model: Pick<Model<string>, "id" | "api" | "provider">,
  push: (event: AssistantMessageEvent) => void,
) => {
  const partial: AssistantMessage = {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: emptyUsage(),
    stopReason: "pending",
    timestamp: Date.now(),
  };
  const indexOf = new Map<string, number>();
  const argumentText = new Map<string, string>();

  // Merged across a block's parts: Anthropic signs thinking on a delta,
  // OpenAI names its item on start and end.
  const metadataOf = new Map<number, Response.ProviderMetadata>();
  const keepMetadata = (part: Response.StreamPartEncoded) => {
    if (part.metadata === undefined || Object.keys(part.metadata).length === 0) return;
    const key = contentKeyOf(part);
    const index = key === undefined ? undefined : indexOf.get(key);
    if (index === undefined) return;
    const metadata = mergeMetadata(metadataOf.get(index), part.metadata);
    metadataOf.set(index, metadata);
    const signature = signatureOf(metadata);
    const content = partial.content[index]!;
    if (content.type === "text") content.textSignature = signature;
    else if (content.type === "thinking") content.thinkingSignature = signature;
    else if (content.type === "toolCall") content.thoughtSignature = signature;
  };

  const append = (part: Response.StreamPartEncoded) => {
    switch (part.type) {
      case "text-start": {
        indexOf.set(`text:${part.id}`, partial.content.push({ type: "text", text: "" }) - 1);
        push({ type: "text_start", contentIndex: indexOf.get(`text:${part.id}`)!, partial });
        return;
      }
      case "text-delta": {
        const index = indexOf.get(`text:${part.id}`);
        if (index === undefined) return;
        (partial.content[index] as TextContent).text += part.delta;
        push({ type: "text_delta", contentIndex: index, delta: part.delta, partial });
        return;
      }
      case "text-end": {
        const index = indexOf.get(`text:${part.id}`);
        if (index === undefined) return;
        const content = (partial.content[index] as TextContent).text;
        push({ type: "text_end", contentIndex: index, content, partial });
        return;
      }
      case "reasoning-start": {
        indexOf.set(
          `thinking:${part.id}`,
          partial.content.push({ type: "thinking", thinking: "" }) - 1,
        );
        push({
          type: "thinking_start",
          contentIndex: indexOf.get(`thinking:${part.id}`)!,
          partial,
        });
        return;
      }
      case "reasoning-delta": {
        const index = indexOf.get(`thinking:${part.id}`);
        if (index === undefined) return;
        (partial.content[index] as ThinkingContent).thinking += part.delta;
        push({ type: "thinking_delta", contentIndex: index, delta: part.delta, partial });
        return;
      }
      case "reasoning-end": {
        const index = indexOf.get(`thinking:${part.id}`);
        if (index === undefined) return;
        const content = (partial.content[index] as ThinkingContent).thinking;
        push({ type: "thinking_end", contentIndex: index, content, partial });
        return;
      }
      case "tool-params-start": {
        const index =
          partial.content.push({
            type: "toolCall",
            id: part.id,
            name: part.name,
            arguments: {},
          }) - 1;
        indexOf.set(`tool:${part.id}`, index);
        push({ type: "toolcall_start", contentIndex: index, partial });
        return;
      }
      case "tool-params-delta": {
        const index = indexOf.get(`tool:${part.id}`);
        if (index === undefined) return;
        argumentText.set(part.id, (argumentText.get(part.id) ?? "") + part.delta);
        push({ type: "toolcall_delta", contentIndex: index, delta: part.delta, partial });
        return;
      }
      case "tool-call": {
        let index = indexOf.get(`tool:${part.id}`);
        const args =
          part.params !== null && typeof part.params === "object" && !Array.isArray(part.params)
            ? (part.params as PiToolCall["arguments"])
            : {};
        if (index === undefined) {
          index =
            partial.content.push({
              type: "toolCall",
              id: part.id,
              name: part.name,
              arguments: args,
            }) - 1;
          indexOf.set(`tool:${part.id}`, index);
          push({ type: "toolcall_start", contentIndex: index, partial });
        }
        const call = partial.content[index] as PiToolCall;
        call.arguments = args;
        push({ type: "toolcall_end", contentIndex: index, toolCall: call, partial });
        return;
      }
      case "response-metadata": {
        if (part.id !== undefined) partial.responseId = part.id;
        if (part.modelId !== undefined) partial.responseModel = part.modelId;
        return;
      }
      case "finish": {
        partial.usage = usageOf(part);
        partial.stopReason = stopOf(part.reason);
        // Pi has no stop reason for a model that would not answer: kept as the model said it.
        if (part.reason === "content-filter" || part.reason === "error") {
          partial.rawStopReason = part.reason;
        }
        return;
      }
      case "error": {
        throw part.error;
      }
      default:
        return;
    }
  };

  return {
    partial,
    onPart: (part: Response.StreamPartEncoded) => {
      append(part);
      keepMetadata(part);
    },
  };
};

/**
 * Stream one answer from an Effect `LanguageModel` as Pi's events.
 */
const streamWith =
  (
    languageModel: LanguageModel.LanguageModel,
    run: RunModel,
    round: RoundModel | undefined,
    refused: Refused | undefined,
  ) =>
  (
    model: Model<string>,
    context: TranscriptContext,
    options?: Pick<SimpleStreamOptions, "signal" | "sessionId" | "reasoning">,
  ) => {
    const events = createAssistantMessageEventStream();
    const push = (event: AssistantMessageEvent) => events.push(event);
    const { partial, onPart } = makeAssistant(model, push);

    const tools = getCurrentTools(context.messages);
    // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- tool calls are not resolved here, so the toolkit's handlers are never needed
    const streamed = languageModel
      .streamText({
        prompt: promptOf(context.messages, model),
        toolkit: toolkitOf(tools),
        disableToolCallResolution: true,
        toolCallValidation: "deferred",
      })
      .pipe(
        Stream.runForEach((part) =>
          Effect.sync(() => onPart(part as unknown as Response.StreamPartEncoded)),
        ),
      ) as Effect.Effect<void, unknown>;
    const asked = (round === undefined ? streamed : round(options?.sessionId)(streamed)).pipe(
      Effect.provideService(ThinkingLevel, options?.reasoning),
      Effect.provideService(ModelRequest, {
        sessionId: options?.sessionId,
        messages: context.messages,
      }),
    );
    const request = refused?.(options?.signal)
      ? // Worded so that Pi does not take it for an error to try again.
        Effect.fail(new PiError({ message: "An extension stopped the run before this request." }))
      : asked;

    push({ type: "start", partial });
    void run(request, options?.signal).then((exit) => {
      const reason = partial.stopReason;
      if (
        Exit.isSuccess(exit) &&
        (reason === "stop" || reason === "length" || reason === "toolUse")
      ) {
        push({ type: "done", reason, message: partial });
        return;
      }
      const stopReason = options?.signal?.aborted ? "aborted" : "error";
      const errorMessage = Exit.isFailure(exit)
        ? failureMessage(exit.cause)
        : reason === "pending"
          ? retryable("The model stream ended without a finish part")
          : retryable("The model finished with an error");
      push({ type: "error", reason: stopReason, error: { ...partial, stopReason, errorMessage } });
    });
    return events;
  };

/** A pi-ai provider named `name` with one model, `name`, backed by `languageModel`. */
export const makeProvider = (
  name: string,
  languageModel: LanguageModel.LanguageModel,
  run: RunModel,
  options: ModelOptions = {},
  round?: RoundModel,
  refused?: Refused,
): Provider => {
  const stream = streamWith(languageModel, run, round, refused);
  return createProvider({
    id: name,
    name,
    auth: {
      apiKey: {
        name: "Effect LanguageModel",
        resolve: async () => ({ auth: {}, source: "alchemy" }),
      },
    },
    models: [
      {
        id: name,
        name,
        api: API,
        provider: name,
        baseUrl: "",
        input: options.images ? ["text", "image"] : ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        reasoning: false,
        contextWindow: options.contextWindow ?? 128_000,
        maxTokens: options.maxTokens ?? 8192,
      },
    ],
    api: { stream, streamSimple: stream },
  }) as Provider;
};
