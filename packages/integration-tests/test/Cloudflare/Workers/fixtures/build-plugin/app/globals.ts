// Types only, so no bundle includes it: the `buildInfo` plugin replaces
// `__BUILD_INFO__` in the app's code.
declare global {
  const __BUILD_INFO__: string;
}

export {};
