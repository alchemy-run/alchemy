/** Pass to DurableObjectStorage for native Codex sessions. */
export const codex = async () => (await import("nanocode-ts/nanocode_wasm_codex.wasm")).default;

/** Pass to DurableObjectStorage to run any of the four native backends. */
export const full = async () => (await import("nanocode-ts/nanocode_wasm.wasm")).default;
