import {
  Miniflare,
  convertV4MiniflareOptions,
  type Response,
  type V4MiniflareOptions,
} from "miniflare";
import type { RolldownOutput } from "rolldown";
import { miniflareModulesFromRolldownOutput } from "./miniflare-module.ts";

export interface MiniflareInstance {
  url: URL;
  fetch(path: string): Promise<Response>;
  fetchText(path: string): Promise<string>;
  fetchJson<T>(path: string): Promise<T>;
  [Symbol.asyncDispose]: () => Promise<void>;
}

// The flat v4 options shape (one Worker with `modules`); miniflare 5 converts
// it to its own config.
export type Options = Extract<V4MiniflareOptions, { modules: Array<any> }>;

export async function createMiniflare(options: Options): Promise<MiniflareInstance> {
  const miniflare = new Miniflare(convertV4MiniflareOptions(options));
  const url = await miniflare.ready;
  const fetch = (path: string) => miniflare.dispatchFetch(`http://localhost${path}`);
  return {
    url,
    fetch,
    fetchText: (path: string) => fetch(path).then((response) => response.text()),
    fetchJson: <T>(path: string) => fetch(path).then((response) => response.json() as Promise<T>),
    [Symbol.asyncDispose]: () => miniflare.dispose(),
  };
}

export async function createMiniflareFromRolldown(
  output: RolldownOutput,
  options: Partial<Options> = {},
): Promise<MiniflareInstance> {
  return createMiniflare({
    modules: miniflareModulesFromRolldownOutput(output.output),
    ...options,
  });
}
