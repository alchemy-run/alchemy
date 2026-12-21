# PureScript: tooling

PureScript's toolchain is small and conventional: one compiler binary (`purs`, Haskell) that also hosts the IDE server, REPL, docs generator and dependency grapher; a build tool and package manager (Spago 1.x, `spago.yaml`); a central **registry** that stores immutable, content-hashed package tarballs and publishes a **package set** (a curated list of versions known to build together) daily; **Pursuit** for API docs with search by type signature; a formatter (`purs-tidy`) and a language server. Incremental compilation is per module by content hash with no interface-based early cutoff. Releases are slow and volunteer-driven: 0.15.15 (2024-02) to 0.15.16 (2026-03) was a 13-month gap. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from a cited source and **(sketch)** when written for this page.

---

## 1. The compiler binary

`purs` provides `compile`, `docs`, `graph`, `ide`, `repl`, `publish` and `bundle` (removed in 0.15.0). It is distributed as prebuilt binaries (GitHub, npm package `purescript`, Nix via `purescript-overlay`); 0.15.16 added statically linked binaries and ARM64 Linux/macOS builds arrived in 0.15.9. It is written in Haskell on GHC 9.8.4 (0.15.16), and is also a Hackage library, which the versioning policy calls "unstable" for library users.

Codegen targets are selectable. **(real, compiler `src/Language/PureScript/Options.hs`)**

```haskell
data CodegenTarget = JS | JSSourceMap | CoreFn | Docs
codegenTargets = Map.fromList
  [ ("js", JS)
  , ("sourcemaps", JSSourceMap)
  , ("corefn", CoreFn)
  , ("docs", Docs)
  ]
```

### 1.1 Incremental builds

`output/cache-db.json` records, per module, each input file's timestamp and SHA-512 content hash; a changed timestamp with an unchanged hash does not trigger a rebuild (since 0.13.4). **(real, `src/Language/PureScript/Make/Cache.hs`)**

```haskell
-- If the timestamps are the same as those in the database, assume the file is
-- unchanged, and return True without checking hashes.
--
-- If any of the timestamps differ from what is in the database, check the
-- hashes of those files. In this case, update the database with any changed
-- timestamps and hashes, and return True if and only if all of the hashes are
-- unchanged.
```

There is no **early cutoff** (skipping dependents when a module's interface did not change): a module is reused only if none of its dependencies were rebuilt after it. **(real, `Make/BuildPlan.hs`)**

```haskell
            Just modTimes ->
              case maximumMaybe modTimes of
                Just depModTime | pbModificationTime pb < depModTime ->
                  prev                        -- a dependency is newer: rebuild this module too
                _ -> M.insert moduleName pb prev
```

The 0.14.0 changelog called re-exports in externs "the first step towards smarter incremental rebuilds, which could skip rebuilding downstream modules when the interface of a module did not change (see #3724)"; no later change implementing it was found. Each module's interface is written as a binary **externs** file (CBOR since 0.13.8). Compiler parallelism is per module, bounded by GHC runtime threads (0.15.14).

## 2. Spago 1.x

Spago is "the standard package manager and build tool". Spago 1.0 is a rewrite configured by `spago.yaml` and backed by the registry; the old Dhall-based Spago is now "Spago legacy", security fixes only (Editor and tool support page). Current release on npm: 1.0.6 (2026-11-29). Its stated goals: "Great UX", "Minimal dependencies" ("Spago only expects `git` and `purs` to be installed") and "Reproducible builds" (package sets plus a lock file).

A project is a **workspace** (where dependencies come from) and one or more **packages** (Bazel-inspired; a subdirectory with its own `workspace` section is a separate workspace). **(real, Spago README)**

```yaml
workspace:
  packageSet:
    url: https://raw.githubusercontent.com/some-user/custom-package-sets/some-release/packages.json
  extraPackages:
    aff:
      path: ../my-purescript-aff
```

Two resolution modes: a **package set** (the default; one version of everything, known to build together) or the registry **solver** with version ranges (`spago init --use-solver`, `spago install --ensure-ranges`). `spago.lock` "tracks the exact dependency tree of a package along with other metadata, such as integrity hashes, and should be committed". Monorepos and polyrepos are supported; an alternate backend is selected per workspace (`backend: cmd: purerl`). Bundling is `spago bundle` over esbuild. Spago does not install npm dependencies: "the JS backend is not the only backend around", so native dependencies are the target's package manager's job (FAQ). Watch mode was dropped in 1.0 in favour of editor rebuilds or `watchexec`.

## 3. The registry and package sets

The registry (spec in `registry-dev/SPEC.md`) replaced Bower in the 0.15 era. Its properties:

| Property | Spec text |
| --- | --- |
| Immutability | "Published packages are stored permanently … dependencies cannot disappear or be altered after publication apart from a short period where unpublishing is supported" |
| Content hashes | "Every package tarball is hashed (SHA256 in SRI format) … suitable for build systems which require hashes such as Nix" |
| Compiler matrix | after publishing, background jobs test the package against other compiler versions and record compatible compilers |
| Package sets | "released once per day if there have been any changes"; a new version enters automatically if the set still builds; dropping packages needs manual trustee action and a major version of the set |
| Forward compatibility | "older clients will always be able to read data written by newer clients", because manifests are inside immutable tarballs forever |
| Non-JS backends | "This feature is not yet implemented" |

Package-set versions are semver over the set (major: a package removed or majorly bumped). The search results for this date show sets tagged `psc-0.15.17-2026121x`, i.e. daily sets for the current compiler (registry set 82.1.0 was named in the 0.15.17 announcement).

This is content addressing at the **package-tarball** level only; code inside a package is not addressed by hash, and builds are keyed by file hashes, not definition hashes. Compare Unison's and Ship's definition-level stores ([Unison tooling](../unison/tooling.md), [Ship tooling](../ship/tooling.md)).

## 4. Pursuit

Pursuit hosts generated API docs for every registry package (built by the registry after publishing). It searches by name or by type, inferring which: "if you search for “a -> b -> a”, then `const` will appear in the search results", and "Pursuit knows that the names you give to the type variables do not matter". Type queries with visible type applications (`forall @a. a -> a`) are not supported (Pursuit help page). In late 2026 Pursuit sits behind bot protection (an Anubis challenge page was returned to an automated fetch), which matters for agent workflows.

## 5. Editor support

The compiler embeds `purs ide server`, which the PureScript language server (LSP, latest 0.18.5, 2025-06) and editor plugins use for completion with auto-import, hover types, go-to-definition, typed holes (`?name`) and case splitting, and quick fixes for missing imports and signatures (Editor and tool support page). 0.15.7 allowed IDE rebuilds without touching the filesystem; 0.15.16 "Speed up IDE performance on large projects". `psa` filters and formats compiler warnings (`--censor-codes=…`), and `pscid` is a file-watcher (2.11.0, 2023).

## 6. Formatter and linting

`purs-tidy` (0.11.1, 2025-10) formats in place or via stdin and has a `check` mode for CI. It needs operator precedences without parsing the whole tree, so it "uses a pre-baked operator precedence table" built from the core and contrib organisations, regenerable for other operators (`generate-operators`). It is built on `purescript-language-cst-parser`, a PureScript implementation of the compiler's CST, which is also the basis for code generators. The compiler's own lints are warnings (unused imports and names, shadowing, missing signatures, wildcard types); 0.15.9 made the linter respect fixity declarations.

## 7. REPL and Try PureScript

`purs repl` (via `spago repl`) evaluates in Node; the browser REPL backend was removed in 0.15.0 in favour of Try PureScript, a hosted compiler. `:type` and `:kind` show inferred types and kinds; the book uses `:type` to show inferred `Partial` constraints.

## 8. Release cadence and project health

| Release | Date | Notable |
| --- | --- | --- |
| 0.13.0 | 2019-06-04 | new CST parser |
| 0.14.0 | 2021-02-25 | polykinds, `Coercible`, roles |
| 0.15.0 | 2022-04-29 | ES modules, type-level `Int`, `Reflectable` |
| 0.15.10 | 2023-07-18 | visible type applications |
| 0.15.15 | 2024-02-07 | `--source-globs-file` |
| 0.15.16 | 2026-03-15 | IDE speed-up, static binaries, GHC 9.8.4 |
| 0.15.17 | 2026-11-13 | attached `derive` clauses |
| 0.15.18-3 | 2026-11-15 | npm prerelease; no unreleased changelog entries in the repository |

(Dates from the npm registry.) The compiler is maintained by a volunteer core team; changelog entries in 2026 come from a handful of contributors. Ecosystem projects move at different speeds: Halogen 7.1.0 (2026-10-11), Spago 1.0.6 (2026-11), Deku (commits 2026-10), simple-json (commits 2026-11), while routing-duplex (2022-11), record-extra (2022-11), Payload (2023-11) and `purs-backend-es` (release 2025-01) are quiet. Several migration guides promise a 0.16 (removing `IsSymbol`, the JS parser for FFI files); no 0.16 has been released. The documentation repo has many error pages that are still templates ("Explain why a user might see this error"), including `PropertyIsMissing` and `AdditionalProperty`.

## 9. AI and agent workflow

Nothing PureScript-specific was found: no official LLM guidance, MCP server or agent-oriented tooling. The properties that help agents are generic: exact types in errors, `purs ide` as a JSON protocol, a formatter with a check mode, and type-directed search (when Pursuit is reachable). The properties that hurt: large row errors, and fewer training examples than TypeScript or Haskell (an assumption, not measured).

## Options this suggests

- **Immutable, hashed registry plus daily curated sets** is a low-cost way to give a small ecosystem reproducible builds; the compiler-compatibility matrix computed by the registry is worth copying. An option is to hash definitions rather than tarballs, which PureScript does not do.
- **Content-hash rebuild checks without interface early cutoff** are the minimum; the 0.14 note shows the team wanted early cutoff and never shipped it. An option is to key rebuilds on hashes of exported signatures (as Ship's `def_sig_hash` does).
- **The CST as a public library** (`language-cst-parser`) is what made a formatter and generators possible without macros. An option is to make the syntax tree a first-class, versioned data type from the start.
- **Search by type** is a cheap, high-value tool for a typed language; an option is to make it available offline and to agents.

## Sources

- Compiler: `src/Language/PureScript/Options.hs`, `Make/Cache.hs`, `Make/BuildPlan.hs`, `Make/Actions.hs`, `VERSIONING_POLICY.md`, `CHANGELOG.md` (0.13.4 content hashes, 0.13.8 CBOR externs, 0.14.0 re-exports note, 0.15.0, 0.15.7, 0.15.9, 0.15.10, 0.15.14, 0.15.16, 0.15.17), `CHANGELOG.d/README.md`. https://github.com/purescript/purescript
- npm registry metadata for `purescript`, `spago`, `purs-tidy`, `purescript-language-server`, `purs-backend-es`, `purescript-psa`, `pscid` (release dates). https://registry.npmjs.org/
- Spago README (`master`, 2026-12-10): tutorial, design goals, package sets, solver, workspace, lock file, monorepo/polyrepo, alternate backends, FAQ. https://github.com/purescript/spago
- Registry spec `SPEC.md` (§1, §2.3–2.4, §3.1, §5.3, §7, §9.5). https://github.com/purescript/registry-dev/blob/master/SPEC.md
- Documentation repo `ecosystem/Editor-and-tool-support.md`, `errors/*.md`. https://github.com/purescript/documentation
- Pursuit help ("searching by type"). https://pursuit.purescript.org/help/users
- `purs-tidy` README. https://github.com/natefaubion/purescript-tidy
- Halogen `CHANGELOG.md` (7.1.0). https://github.com/purescript-halogen/purescript-halogen
- 0.15.17 announcement on Discourse and package-set release tags (via search results). https://discourse.purescript.org/t/purescript-0-15-17/6249 , https://github.com/purescript/package-sets/releases
