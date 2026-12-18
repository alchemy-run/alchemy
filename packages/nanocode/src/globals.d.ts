declare module "nanocode-ts/*.wasm" {
  const module: WebAssembly.Module;
  export default module;
}

declare module "cloudflare:workers" {
  export const env: unknown;
  export class WorkerEntrypoint<Env> {
    protected readonly env: Env;
    protected readonly ctx: ExecutionContext;
  }
}
