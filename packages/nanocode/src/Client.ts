import * as Cloudflare from "nanocode-ts/cloudflare/transport";

// The SDK's browser utilities, unchanged. `Plans` is left out because an
// Alchemy agent serves no provider sign-in routes.
export {
  Capabilities,
  CodeEdit,
  Config,
  Diff,
  LiveEvent,
  Markdown,
  Pickers,
  Relay,
  Retry,
  Reuse,
  Selection,
  ServerEvents,
  Subagents,
  Syntax,
  TabLeader,
  Tool,
  Transcript,
  Transport,
} from "nanocode-ts/client";

export { ReconnectExhaustedError } from "nanocode-ts/cloudflare/transport";

/**
 * Creates the SDK transport for an Alchemy-deployed runner URL. It supports
 * streaming, resume, attachments, hands and subagents.
 */
export function create(options: Options): Client {
  if (!options.url) return Cloudflare.create(options);
  return Cloudflare.create({ ...options, url: runnerUrl(options.url).href });
}

function runnerUrl(base: string) {
  const url = new URL(base);
  if (url.username || url.password) throw new Error("Credentials are not allowed in the URL");
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw new Error("Invalid URL protocol");
  url.pathname = url.pathname.replace(/\/?$/, "/");
  url.search = "";
  url.hash = "";
  return url;
}
export type Options = Cloudflare.create.Options;
export type Client = Cloudflare.create.ReturnType;
export type Model = Cloudflare.Model;
