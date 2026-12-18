export { claude, codex } from "./Storage.ts";

/** The full build, which runs any of the four native backends. */
export const full = async () => (await import("nanocode-ts/nanocode_wasm.wasm")).default;
