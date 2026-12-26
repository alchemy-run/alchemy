declare module "nanocode-ts/*.wasm" {
  const module: WebAssembly.Module;
  export default module;
}

declare module "@hyzyla/pdfium/pdfium.wasm" {
  const module: WebAssembly.Module;
  export default module;
}
