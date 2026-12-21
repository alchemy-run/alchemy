# CUE: tooling

CUE ships as one Go binary, `cue`, that is evaluator, validator, converter, formatter, refactoring tool, module client, workflow runner and language server at once. Modules follow Go's design closely (module paths with major-version suffixes, minimal version selection, no lock file) but are distributed through OCI registries, the same infrastructure as container images, with a Central Registry run by CUE Labs. Language evolution is managed by a per-module `language.version`, per-file `@experiment(...)` attributes with preview/stable stages, and `cue fix` / `cue mod upgrade` rewriting old code. The language server (`cue lsp`) matured through 2026. CUE Labs began shipping its own signed distribution with v0.18, the first long-term-support line. There is no content-addressed codebase store; module zips are content-addressed only as OCI blobs.

Back to [overview](overview.md).

Snippets are **(real)** when copied from a cited source and **(sketch)** when written for this page.

## 1. The `cue` command

| Command | Does |
| --- | --- |
| `cue eval` | Evaluate and print CUE (incomplete values allowed; `-c` requires concreteness; `-i` prints errors inline as `_|_ // msg`) |
| `cue export` | Emit concrete data as JSON/YAML/TOML/text/CUE; fails on incomplete values |
| `cue vet` | Validate CUE and data files (JSON, YAML, TOML, text) against schemas (`-d '#Schema'`); silent on success |
| `cue def` | Print a consolidated, normalised CUE file; `--out jsonschema|openapi` |
| `cue import` / `cue get go` / `cue get crd` | Convert JSON Schema, OpenAPI, Protobuf, YAML, JSON, Go packages, Kubernetes CRDs into CUE |
| `cue trim` | Remove fields implied by constraints |
| `cue fmt` | Format; the new formatter (`formatv2`) is the default from v0.18 |
| `cue fix` | Apply language migrations (`--exp=explicitopen,aliasv2`, openlists) |
| `cue cmd` | Run workflow commands from `_tool.cue` files ([effects](effects.md#3-the-tooling-layer-commands-and-tasks)) |
| `cue mod init/tidy/get/publish/edit/mirror/resolve/upgrade/registry` | Module management; `cue mod registry` starts an in-memory OCI registry for testing |
| `cue login` | Authenticate to a registry |
| `cue lsp` | Language server |
| `cue exp gengotypes`, `cue exp ast` | Experimental generators and inspectors |
| `cue refactor imports` | Rewrite import paths |

Inputs mix freely: "Input arguments can be CUE packages, CUE files, non-CUE files, or some combinations of those" (`cue help vet`), and since v0.18 "Packages can be combined with individual files, e.g. `cue vet ./schemapkg extra-schema.json data.yaml`".

## 2. Modules and the registry

### `cue.mod/module.cue` is CUE validated by CUE

**(real, modules reference, abridged)**

```cue
module!: #Module
language?: version?: #Semver
source?: #Source
deps?: [#Module]: #Dep

#Dep: {
	v!: #Semver
	default?: bool
}
#Module: =~#"^[^@]+(@v(0|[1-9]\d*))$"#
```

A real one, as written by `cue mod tidy`: **(real, Central Registry tutorial)**

```cue
module: "glacial-tech.example/frostyapp@v0"
language: {
	version: "v0.17.0"
}
deps: {
	"github.com/cue-labs/examples/frostyconfig@v0": {
		v: "v0.0.1"
	}
}
```

### Minimal version selection, no lock file

"CUE uses an algorithm called Minimal version selection (MVS) … Unlike other dependency management systems, the build list is not saved in a 'lock' file. MVS is deterministic, and the build list doesn't change when new versions of dependencies are released" (modules reference). Much of the reference is "taken directly from the Go modules reference".

### OCI registries

"Modules are downloaded from OCI-compliant artifact registries. This means that if you are deploying CUE to the cloud, you can use the same distribution mechanism that you might be using for Docker images." A module version is an OCI manifest pointing at a zip (layer 0) and a copy of `module.cue` (layer 1) "which enables fast access to the dependency information without the need to download the entire module archive." `CUE_REGISTRY` maps module path prefixes to registries; the default is the Central Registry (`registry.cue.works`), which rate-limits anonymous use. v0.18 changed zip file ordering, which "changes the digests of newly published modules". We did not find a checksum database or `cue.sum`-style verification in the reference.

### Local replacement (v0.17)

`cue.mod/local-module.cue` substitutes a dependency with a local directory or another module during development and is excluded from publishing; replacements are "subject to minimum-version selection like any other dependency" (v0.17.1).

## 3. Language versions, experiments and migrations

Each module declares the language version its files are written in; the evaluator interprets each module at its own version and refuses newer ones. **(real, "CUE language versions")**

> Given an evaluator version **E** and a module version **V**: if **V** is after **E**, the evaluator will fail with an error (module is too new); if **V** is before **E**, the evaluator will interpret the module as if it were evaluator version **V**.

Experiments are per file and staged. **(real, `internal/cueexperiment/file.go`)**

```go
//	preview:     the version from when the experiment was introduced.
//	stable:      the version from when it is permanently set to true.
//	withdrawn:   results in an error if the user attempts to use the flag.
ExplicitOpen bool `experiment:"preview:v0.15.0,stable:v0.18.0"`
Try          bool `experiment:"preview:v0.16.0"`
ShortCircuit bool `experiment:"preview:v0.17.0,stable:v0.19.0"`
Functions    bool `experiment:"preview:v0.18.0"`
OpenLists    bool `experiment:"preview:v0.18.0"`
Predicates   bool `experiment:"preview:v0.19.0"`
```

`cue mod upgrade` (v0.18) "rewrites every CUE file, including those under `cue.mod`, then records the version"; it "rewrites without loading, so unresolved imports do not block it", and "An unconvertible file stops the upgrade before anything is written, unless `--force` is given". Files outside a module declare a version with `@version(v0.17.0)`. Global behaviour switches use `CUE_EXPERIMENT` (e.g. `evalv3`, `formatv2=0`).

## 4. Editor support: `cue lsp`

The language server runs over stdio or as a shared daemon (`--listen`, `--remote=auto`). Its 2026 feature list from release notes: organize imports (v0.17, "not yet capable of suggesting missing imports"), debounced diagnostics, rename distinguishing fields from aliases, goto-definition across `&` and `|` (v0.17); hover "shows its value with all conjuncts unified", standard library completion and hover, function-literal support, doc comments by semantic ownership, symlink robustness (v0.18). The release notes still say "The server is still under active development".

## 5. Formatter

`cue fmt` rewrites files to the standard format; v0.18 made `formatv2` the default ("improves field and trailing-comment alignment and multi-line expression layout") and keeps the old one behind `CUE_EXPERIMENT=formatv2=0`. Formatting is also how migrations normalise syntax (`~X` to `~(X)`).

## 6. Playground, embedding and distribution

The playground (cue.dev/play) is a TypeScript UI over a Wasm build of the Go evaluator. The Go module `cuelang.org/go` is the embedding API; `libcue` (C, preview) and `cue-api-java` reach other hosts. From v0.18, CUE Labs builds, signs and publishes the binary, playground and docs at cue.dev: "Over time, our build will differ from CUE OSS as we backport fixes to LTS releases" (blog, 2026-11-24). The Homebrew tap was retired for Homebrew's own formula (v0.18.0-rc.2).

## 7. Testing and quality infrastructure

- **Unity**: "continuous testing of third party projects provided by Unity", a corpus users can add their projects to, run against language and evaluator changes.
- **Executable spec**: code blocks in `doc/ref/spec.md` are checked by `go test ./doc/ref` against claims like `// => error: feild1: field not allowed`.
- **Evaluator stats**: `CUE_STATS_FILE` ([runtime](runtime.md#observing-cost)).
- **Txtar tests** with `@test(eq, …)` / `@test(err, code=…)` attributes across `cue/testdata`.

## 8. Stability policy

Pre-1.0. Breaking changes are marked ⚠️ in release notes and gated by language version plus `cue fix`. v0.18 is "our first Long-Term Support (LTS) version … each LTS version is supported for a fixed period. We will share how long that is before v0.19 ships", and a "CUE v1 roadmap" is promised. CUE Enterprise sells support for the same binary. "CUE is, and will remain, an open-source project under the Apache 2.0 license."

## 9. AI and agent workflow

We found no CUE-specific agent tooling in the docs or release notes. The properties that matter for agents are generic: order-independent files (an agent can add a constraint file without editing others), errors with every contributing position, `cue vet` as a fast check, and `cue trim`/`cue fix` as mechanical rewrites.

## What to take (options)

| Option | Gain | Cost |
| --- | --- | --- |
| Per-module language version with old semantics preserved for old modules | Breaking language changes without breaking the ecosystem | The evaluator carries every historical semantics; migrations must be mechanical |
| Per-file experiments with recorded preview/stable versions and a fixer | Real usage before stabilising; machine-readable lifecycle | Many dialects at once |
| Module metadata written in the language itself and validated by its own schema | No separate manifest format | Bootstrapping: the tool needs the language to read its config |
| OCI registries for distribution | Reuse of existing registries, auth and mirroring | Content addressing only at the blob level; no semantic hashing |
| MVS without lock files | Deterministic builds with no lock churn | Upgrades are explicit; no "latest compatible" resolution |
| An in-memory registry command for tests | Hermetic tests of publish/resolve | One more command |

## What to leave (options)

| CUE choice | Why not |
| --- | --- |
| One binary that is also the only implementation | Couples language and tool releases; no independent checker |
| Version-tagged module zips as the unit of identity | Our requirements ask for content-addressed definitions and early cutoff, not whole-module versions |

## Questions raised

1. If the new language has a content-addressed store, does it still need language versions per module, or can each definition record the semantics it was elaborated under?
2. Is OCI a good transport for content-addressed code too (definitions as blobs), letting Alchemy reuse cloud registries?
3. Should experiments be per definition rather than per file?

## Sources

All read 2026-12-20.

- Modules reference (read in full): https://cuelang.org/docs/reference/modules/
- "CUE language versions": https://cuelang.org/docs/concept/cue-language-version/
- Central Registry tutorial: https://cuelang.org/docs/tutorial/working-with-the-central-registry/
- `cue help` pages (`vet`, `eval`, `def`, `trim`, `cmd`, `commands`, `experiments`): https://cuelang.org/docs/reference/command/
- `cmd/cue/cmd` sources (command list, `lsp.go`, `fmt.go`, `modregistry.go`): https://github.com/cue-lang/cue/tree/master/cmd/cue/cmd
- `internal/cueexperiment/file.go`: https://github.com/cue-lang/cue/blob/master/internal/cueexperiment/file.go
- Release notes v0.17.0, v0.17.1, v0.18.0 (LSP, formatter, modules, `cue mod upgrade`): https://github.com/cue-lang/cue/releases
- "CUE for the Long Term" (2026-11-24): https://cue.dev/blog/the-cue-labs-distribution/
- Playground README: https://github.com/cue-lang/cuelang.org/tree/master/playground; libcue how-to: https://cuelang.org/docs/howto/build-libcue-shared-library/
- evalv3 FAQ (Unity): https://cuelang.org/docs/concept/faq/upgrading-from-evalv2-to-evalv3/
- Spec checking notation: https://github.com/cue-lang/cue/blob/master/doc/ref/spec.md
