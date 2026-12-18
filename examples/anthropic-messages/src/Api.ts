// src/Api.ts
import * as Anthropic from "@alchemy.run/anthropic";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

const Bindings = Layer.mergeAll(
  Anthropic.CreateMessageHttp,
  Anthropic.CountMessageTokensHttp,
  Anthropic.CreateMessageBatchHttp,
  Anthropic.ReadWriteFilesHttp,
  Anthropic.ReadModelsHttp,
);

const MODEL = "claude-haiku-4-5";
const SYSTEM = "Answer with one word: bug, feature or question.";

/** The text blocks of a message, joined. */
const textOf = (content: ReadonlyArray<unknown>) =>
  content
    .flatMap((block) =>
      typeof block === "object" && block !== null && "text" in block ? [String(block.text)] : [],
    )
    .join("");

/**
 * - `POST /classify` answers with the kind of ticket the body is
 * - `POST /count` counts the tokens the body would use, without sending it
 * - `POST /batches` classifies one ticket per line, at half price, later
 * - `GET /batches/:id` reads a batch's answers once it has ended
 * - `DELETE /batches/:id` cancels a batch that is running, or deletes one that has ended
 * - `POST /summaries` uploads the body as a file and summarizes it
 * - `GET /model` reads the limits of the model the Worker uses
 */
export default class Api extends Cloudflare.Worker<Api>()(
  "Api",
  { main: import.meta.url },
  Effect.gen(function* () {
    const createMessage = yield* Anthropic.CreateMessage();
    const countTokens = yield* Anthropic.CountMessageTokens();
    const batches = yield* Anthropic.CreateMessageBatch();
    const files = yield* Anthropic.ReadWriteFiles();
    const models = yield* Anthropic.ReadModels();

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://api");
        const [, route, id = ""] = url.pathname.split("/");

        if (route === "classify") {
          const message = yield* createMessage({
            model: MODEL,
            max_tokens: 16,
            system: SYSTEM,
            messages: [{ role: "user", content: yield* request.text }],
          });
          return yield* HttpServerResponse.json({
            kind: textOf(message.content).trim().toLowerCase(),
            outputTokens: message.usage.output_tokens,
          });
        }

        if (route === "count") {
          const { input_tokens } = yield* countTokens({
            model: MODEL,
            system: SYSTEM,
            messages: [{ role: "user", content: yield* request.text }],
          });
          return yield* HttpServerResponse.json({ inputTokens: input_tokens });
        }

        if (route === "batches" && request.method === "POST") {
          const tickets = (yield* request.text).split("\n").filter((line) => line.trim() !== "");
          const batch = yield* batches.create(
            tickets.map((ticket, index) => ({
              custom_id: `ticket-${index}`,
              params: {
                model: MODEL,
                max_tokens: 16,
                system: SYSTEM,
                messages: [{ role: "user", content: ticket }],
              },
            })),
          );
          return yield* HttpServerResponse.json({ batchId: batch.id }, { status: 202 });
        }

        if (route === "batches" && request.method === "DELETE") {
          const batch = yield* batches.get(id);
          if (batch === undefined) return HttpServerResponse.text("not found", { status: 404 });
          // A batch still running is cancelled; one that has ended is deleted.
          if (batch.processing_status === "ended") yield* batches.delete(id);
          else yield* batches.cancel(id);
          return yield* HttpServerResponse.json({ was: batch.processing_status });
        }

        if (route === "batches") {
          const batch = yield* batches.get(id);
          if (batch === undefined) return HttpServerResponse.text("not found", { status: 404 });
          if (batch.processing_status !== "ended") {
            return yield* HttpServerResponse.json({ status: batch.processing_status });
          }
          const results = yield* batches.results(id).pipe(Stream.runCollect);
          // The answers are read; the batch has nothing left to give.
          yield* batches.delete(id);
          return yield* HttpServerResponse.json({
            status: "ended",
            kinds: Object.fromEntries(
              Array.from(results).map((line) => [
                line.custom_id,
                line.result.type === "succeeded"
                  ? textOf(line.result.message.content).trim().toLowerCase()
                  : line.result.type,
              ]),
            ),
          });
        }

        if (route === "summaries") {
          // Uploaded once and referenced by id, not sent with each request.
          const file = yield* files.upload({
            file: new File([yield* request.text], "document.txt", { type: "text/plain" }),
            expiresInSeconds: 3600,
          });
          const message = yield* createMessage({
            model: MODEL,
            max_tokens: 64,
            messages: [
              {
                role: "user",
                content: [
                  { type: "document", source: { type: "file", file_id: file.id } },
                  { type: "text", text: "Summarize this document in one sentence." },
                ],
              },
            ],
          });
          yield* files.delete(file.id);
          return yield* HttpServerResponse.json({ summary: textOf(message.content) });
        }

        if (route === "model") {
          const model = yield* models.get(MODEL);
          return yield* HttpServerResponse.json({
            id: model?.id,
            maxInputTokens: model?.max_input_tokens,
          });
        }
        return HttpServerResponse.text("ok");
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(Bindings)),
) {}
