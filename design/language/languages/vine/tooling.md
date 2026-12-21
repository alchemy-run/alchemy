# Vine: tooling

Install, CLI, REPL, editor support, and debug vs release builds. Back to [overview](overview.md).

---

## CLI

```bash
cargo install --git https://github.com/VineLang/vine --locked
vine run prog.vi                   # build + run, prints stats
vine run prog.vi --workers 16      # parallel IVM
vine run prog.vi --breadth-first   # alias --depth: measure parallel depth
vine run prog.vi --heap 16G        # default heap 4 GiB on 64-bit, 1 GiB on 32-bit, halved until allocation succeeds; -H, K/M/G suffixes
vine build prog.vi                 # emit .iv
vine repl --lib vine/examples/fib_repl.vi
vine fmt; vine lsp -- src/main.vi  # VSCode extension, Helix via tree-sitter
```

The stats `vine run` prints are on [runtime](runtime.md#4-statistics-and-performance). `vine build --config KEY VALUE` and the build-time optimizer flags are on [metaprogramming](metaprogramming.md#configurable-constants-source-only); how the REPL shows values (impl search on a live program) is on [metaprogramming](metaprogramming.md#the-repl-does-impl-search-on-a-running-program).

## Debug and release modes

Debug mode keeps `debug::log` and gives backtraces; release mode erases them and reports only that the net misbehaved:

```
$ vine run divide.vi --debug
ERROR: attempted to divide by zero
  @ #divide::divide (divide.vi:9:12)
  @ #divide::main (divide.vi:4:24)
Error: the net did not return its `IO` handle
```

"The net did not return its `IO` handle" is the only release-mode failure: errors are erasers that swallow `IO`.

## What we leave

- Release-mode errors that erase everything to "the net did not return its IO handle".

## Sources

- Vine docs: [/tooling/](https://vine.dev/docs/tooling/), [editor](https://vine.dev/docs/tooling/editor), [cli](https://vine.dev/docs/tooling/cli), [repl](https://vine.dev/docs/tooling/repl), [debug](https://vine.dev/docs/tooling/debug), [installation](https://vine.dev/docs/starting/installation)
- Repository: `vine/examples/fib_repl.vi`
- Full list: [overview](assessment.md#sources)
