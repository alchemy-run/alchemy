import * as Effect from "effect/Effect";
import { contentTypeForModule } from "../../Workers/ModuleContentType.ts";
import { ScriptContentError, type ScriptContent, type ScriptInfo } from "../WriteScripts.ts";

/**
 * Cloudflare quotes the etag header; the script object's etag isn't.
 *
 * @internal
 */
export const unquote = (etag: string) => etag.replace(/^(?:W\/)?"(.*)"$/, "$1");

/**
 * A script's content response as modules. Fails `ScriptContentError` for a
 * body that isn't `multipart/form-data` (a service-worker script is sent as
 * `application/javascript`), one that doesn't parse, or one without an
 * entrypoint.
 *
 * @internal
 */
export const parseScriptContent = (response: {
  namespace: string;
  name: string;
  contentType: string;
  etag: string;
  entrypoint: string | undefined;
  body: Blob;
}): Effect.Effect<ScriptContent, ScriptContentError> =>
  Effect.gen(function* () {
    const { namespace, name, contentType } = response;
    const fail = (message: string) =>
      new ScriptContentError({ namespace, scriptName: name, contentType, message });
    if (!contentType.toLowerCase().startsWith("multipart/form-data")) {
      return yield* fail(`the content is ${contentType}, not multipart/form-data`);
    }
    if (!response.entrypoint) return yield* fail("the content names no entrypoint");
    const form = yield* Effect.tryPromise({
      try: () =>
        new Response(response.body, { headers: { "content-type": contentType } }).formData(),
      catch: (cause) => fail(`the content doesn't parse as multipart/form-data: ${String(cause)}`),
    });
    // The content endpoint sends the main module as a part without a
    // filename, and re-types others (a source map arrives as JSON), so
    // every part is re-typed from its name the way Alchemy uploads it.
    const modules = yield* Effect.tryPromise({
      try: () =>
        Promise.all(
          [...form.entries()].map(async ([partName, value]) => ({
            name: partName,
            type: contentTypeForModule(partName),
            bytes: await new Blob([value]).arrayBuffer(),
          })),
        ),
      catch: (cause) => fail(`a module couldn't be read: ${String(cause)}`),
    });
    return { etag: unquote(response.etag), mainModule: response.entrypoint, modules };
  });

/**
 * A script's info from the API's script object, the etag unquoted.
 *
 * @internal
 */
export const toScriptInfo = (
  name: string,
  script: {
    etag?: string | null;
    createdOn?: string | null;
    modifiedOn?: string | null;
    tags?: readonly string[] | null;
  },
): ScriptInfo => ({
  name,
  etag: script.etag ? unquote(script.etag) : undefined,
  createdOn: script.createdOn ?? "",
  modifiedOn: script.modifiedOn ?? "",
  tags: [...(script.tags ?? [])],
});
