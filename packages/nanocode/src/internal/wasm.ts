/** Compile the SDK's full build in Node.js. Entity bundles load it only once a session runs. */
export async function compileWasm() {
  const { readFile } = await import("node:fs/promises");
  return WebAssembly.compile(
    await readFile(new URL(import.meta.resolve("nanocode-ts/nanocode_wasm.wasm"))),
  );
}
