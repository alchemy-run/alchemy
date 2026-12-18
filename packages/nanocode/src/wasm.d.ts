declare module "nanocode-ts/*.wasm" {
  const module: WebAssembly.Module;
  export default module;
}
