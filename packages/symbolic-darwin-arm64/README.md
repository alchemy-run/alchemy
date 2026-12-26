# @alchemy.run/symbolic-darwin-arm64

The native engine of [`@alchemy.run/symbolic`](https://www.npmjs.com/package/@alchemy.run/symbolic) for macOS on arm64, with the z3 solver built into it.

You do not install this yourself. `@alchemy.run/symbolic` lists it as an optional dependency, and your package manager installs the one that fits the machine. Where none is installed, the engine `@alchemy.run/symbolic` carries is used, with `z3` from the path or the solver built for WebAssembly.
