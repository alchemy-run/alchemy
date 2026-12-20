import type { Stored } from "@alchemy.run/ai/Middleware";
import type { ModelService } from "@alchemy.run/ai/Model";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import { messagesStream } from "./model.ts";
import type { ConvertPdf } from "./pdfPages.ts";

const invalid = (status: number, message: string) =>
  Response.json({ error: { type: "invalid_request_error", message } }, { status });
const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const content = (v: unknown): boolean =>
  typeof v === "string" || (Array.isArray(v) && v.every(block));
const base64 = (v: unknown): boolean =>
  object(v) &&
  v.type === "base64" &&
  typeof v.media_type === "string" &&
  typeof v.data === "string";
const block = (v: unknown): boolean => {
  if (!object(v)) return false;
  switch (v.type) {
    case "text":
      return typeof v.text === "string";
    case "thinking":
      return typeof v.thinking === "string";
    case "image":
      return base64(v.source);
    case "document":
      return (
        base64(v.source) &&
        (v.title === undefined || v.title === null || typeof v.title === "string")
      );
    case "tool_use":
      return typeof v.id === "string" && typeof v.name === "string" && "input" in v;
    case "tool_result":
      return (
        typeof v.tool_use_id === "string" &&
        content(v.content) &&
        (v.is_error === undefined || typeof v.is_error === "boolean")
      );
    default:
      return false;
  }
};

const isMessages = (body: unknown, name: string): body is Parameters<typeof messagesStream>[2] =>
  object(body) &&
  body.model === name &&
  Array.isArray(body.messages) &&
  body.messages.every(
    (m) =>
      object(m) &&
      (m.role === "user" || m.role === "assistant" || m.role === "system") &&
      content(m.content),
  ) &&
  (body.system === undefined || content(body.system)) &&
  (body.tools === undefined ||
    (Array.isArray(body.tools) &&
      body.tools.every(
        (t) =>
          object(t) &&
          typeof t.name === "string" &&
          (t.description === undefined || typeof t.description === "string") &&
          object(t.input_schema),
      )));

export const effectModel = (
  request: Request,
  model: ModelService,
  as: Stored | undefined,
  name: string,
  convert?: ConvertPdf,
): Effect.Effect<Response, never, RuntimeContext> =>
  Effect.gen(function* () {
    const path = new URL(request.url).pathname;
    if (path === "/warm") return new Response(null, { status: 204 });
    if (path !== "/model" || request.method !== "POST") return invalid(404, "not_found");
    const body = yield* Effect.tryPromise(() => request.json()).pipe(
      Effect.orElseSucceed(() => undefined),
    );
    if (!isMessages(body, name)) return invalid(400, "invalid model request");
    return yield* messagesStream(model, as, body, request.signal, convert);
  });
