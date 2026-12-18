# @alchemy.run/formal-effect-darwin-arm64

The native engine of [`@alchemy.run/formal-effect`](https://www.npmjs.com/package/@alchemy.run/formal-effect) for macOS on arm64, with the z3 solver built into it.

You do not install this yourself. `@alchemy.run/formal-effect` lists it as an optional dependency, and your package manager installs the one that fits the machine. Where none is installed, the engine `@alchemy.run/formal-effect` carries is used, with `z3` from the path or the solver built for WebAssembly.
