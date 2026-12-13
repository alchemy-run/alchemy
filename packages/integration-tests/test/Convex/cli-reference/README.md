# CLI compatibility fixtures

Only tests load this esbuild reference. It preserves the Convex CLI port for exact comparisons against the installed CLI, including module bytes and source maps. The test folder writer makes module declarations readable by the official CLI. Neither is included in the provider.

The production Rolldown tests compare the deployment structure with this reference and exercise functions on a backend. Chunk names, code and source maps depend on the bundler.
