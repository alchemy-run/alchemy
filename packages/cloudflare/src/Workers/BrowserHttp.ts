import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeAccountAuth } from "../internal/AccountAuth.ts";
import { ReadSecretBinding } from "../SecretsStore/ReadSecretBinding.ts";
import { Browser } from "./Browser.ts";
import type { BrowserBinding } from "./BrowserBinding.ts";
import { makeHttpBrowserClient } from "./BrowserHttpClient.ts";

/**
 * Implementation of {@link Browser} over the Browser Rendering REST API,
 * usable from any host. The host gets one account API token granted
 * `Browser Rendering Write` (which Cloudflare's dashboard now shows as
 * `Browser Run Write`), the permission group that runs the quick actions.
 *
 * The JSON quick actions (`content`, `markdown`, `scrape`, `links`,
 * `snapshot`, `json`) work as over the native binding; `raw`, `fetch`,
 * `screenshot` and `pdf` have no REST equivalent and die. Inside a Worker,
 * prefer `BrowserBinding`, which needs no token.
 *
 * @layer
 * @provides Cloudflare.Browser
 * @product Browser Rendering
 * @category Workers & Compute
 */
export const BrowserHttp = Layer.effect(
  Browser,
  Effect.gen(function* () {
    const makeAuth = yield* makeAccountAuth("BrowserRendering", "Browser Rendering Write");
    return Effect.fn(function* (_binding: BrowserBinding) {
      const { authorize, accountId } = yield* makeAuth();
      return makeHttpBrowserClient({
        authorize: (eff) => authorize(eff) as never,
        accountId: yield* accountId,
      });
    });
  }),
).pipe(Layer.provide(ReadSecretBinding));
