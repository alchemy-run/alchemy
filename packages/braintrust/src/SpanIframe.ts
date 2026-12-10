import * as SpanIframes from "@distilled.cloud/braintrust/span_iframes";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { catchNotFound, ignoreNotFound } from "./internal.ts";
import type { Providers } from "./Providers.ts";

export type SpanIframeProps = SpanIframes.CreateSpanIframeRequest;
export type SpanIframeAttrs = SpanIframes.SpanIFrame;

export type SpanIframe = Resource<
  "Braintrust.SpanIframe",
  SpanIframeProps,
  SpanIframeAttrs,
  never,
  Providers
>;

/**
 * A Braintrust span iframe — embeds a custom web application inside the span
 * inspector UI for a project.
 *
 * Changing `project_id` replaces the span iframe.
 *
 * @see https://www.braintrust.dev/docs/api-reference/span-iframes/create-span-iframe
 *
 * ### Creating a SpanIframe
 * ```typescript
 * const iframe = yield* Braintrust.SpanIframe("TraceViewer", {
 *   project_id: project.id,
 *   name: "Custom Trace Viewer",
 *   url: "https://internal.example.com/trace-viewer",
 *   post_message: true,
 * });
 * ```
 *
 * @resource
 * @product Project
 */
export const SpanIframe = Resource<SpanIframe>("Braintrust.SpanIframe");

export const SpanIframeProvider = () =>
  Provider.effect(
    SpanIframe,
    Effect.gen(function* () {
      const create = yield* SpanIframes.createSpanIframe;
      const get = yield* SpanIframes.getSpanIframeBySpanIframeId;
      const update = yield* SpanIframes.updateSpanIframe;
      const del = yield* SpanIframes.deleteSpanIframe;

      return {
        stables: ["id", "project_id", "created"],
        diff: Effect.fn(function* ({ olds, news }) {
          if (!isResolved(news)) return undefined;
          if (olds.project_id !== news.project_id) {
            return { action: "replace" } as const;
          }
        }),
        list: () =>
          Stream.runCollect(SpanIframes.getSpanIframe.items({})).pipe(
            Effect.map((chunk) => Array.from(chunk)),
          ),
        read: Effect.fn(function* ({ olds, output, previous }) {
          if (output?.id) {
            return yield* get({ span_iframe_id: output.id }).pipe(catchNotFound);
          }
          if (olds?.name && olds.project_id) {
            const existing = yield* SpanIframes.getSpanIframe
              .items({
                span_iframe_name: olds.name,
              })
              .pipe(
                Stream.filter((s) => s.name === olds.name && s.project_id === olds.project_id),
                Stream.runHead,
                Effect.map(Option.getOrUndefined),
                catchNotFound,
              );
            if (existing) {
              return existing.id === previous?.id ? existing : Unowned(existing);
            }
          }
          return undefined;
        }),
        reconcile: Effect.fn(function* ({ news, output }) {
          const observed = output?.id
            ? yield* get({ span_iframe_id: output.id }).pipe(catchNotFound)
            : undefined;

          if (observed === undefined) {
            return yield* create(news);
          }

          return yield* update({
            span_iframe_id: observed.id,
            name: news.name,
            description: news.description,
            url: news.url,
            post_message: news.post_message,
          });
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({ span_iframe_id: output.id }).pipe(ignoreNotFound);
        }),
      };
    }),
  );
