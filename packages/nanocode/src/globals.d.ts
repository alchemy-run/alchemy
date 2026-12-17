declare module "nanocode-ts/nanocode_wasm*.wasm" {
  const module: WebAssembly.Module;
  export default module;
}
