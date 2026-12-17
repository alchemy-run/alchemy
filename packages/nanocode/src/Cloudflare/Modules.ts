/** Smaller build for direct Claude sessions without local Code Mode. */
export const claude = async () => (await import("nanocode-ts/nanocode_wasm_claude.wasm")).default;

/** Pass to DurableObjectStorage for direct Codex sessions without local Code Mode. */
export const codex = async () => (await import("nanocode-ts/nanocode_wasm_codex.wasm")).default;

/** Pass to DurableObjectStorage to run any of the four native backends. */
export const full = async () => (await import("nanocode-ts/nanocode_wasm.wasm")).default;
