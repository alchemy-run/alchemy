# Dafny: tooling

Dafny ships as one .NET tool, `dafny`, with git-style subcommands (`verify`, `build`, `run`, `translate`, `test`, `audit`, `format`, `doc`, `measure-complexity`, `generate-tests`, `server`), a language server that verifies as you type in VS Code, and an opt-in standard library. There is no package manager or registry; verified libraries travel as `.doo` archives. The IDE caches verification results per symbol in memory, the CLI does not cache at all, so large projects build their own parallel, cached verification pipelines. The project is MIT-licensed, hosted at `dafny-lang/dafny`, and maintained mostly by Amazon's Automated Reasoning Group; release cadence slowed sharply after 4.11.0 (August 2025). Back to [overview](overview.md).

Sources: User Guide §13 and §14 at repo commit `44eac13` (2026-12-21), the language-server sources, GitHub API queries on 2026-12-20, and the AWS and IronFleet papers. Snippets are **(real)** or **(sketch)** as marked.

---

## 1. The CLI

```sh
dafny verify  src/*.dfy                     # parse, resolve, verify
dafny build   --target:js A.dfy             # verify, translate, build
dafny run     A.dfy -- arg1 arg2            # verify, build, run Main
dafny translate rs dfyconfig.toml           # emit target source only
dafny test    --coverage-report out/ A.dfy  # run {:test} methods
dafny audit   --report-file audit.md A.dfy  # list axioms, assumes, externs, decreases *
dafny format  --check .                     # indentation-only formatter
dafny doc     --output docs/ src/           # HTML from doc comments (experimental)
dafny measure-complexity --mutations 10 --log-format csv A.dfy
dafny generate-tests Block A.dfy            # verifier-driven test inputs (experimental)
dafny server                                # LSP language server
```
**(sketch, assembled from User Guide §13.6.1)**

Exit codes: 0 success, 1 bad arguments, 2 parse/resolution errors, 3 compilation errors, 4 verification errors (§13.6.3). Output from `--log-format text|csv|json` includes per-batch outcome, duration and resource count. The legacy option-only CLI (`dafny /compile:0 ...`) still works and is "discouraged". Useful filters: `--filter-symbol=Module.Method`, `--filter-position=file.dfy:12-20`, `--isolate-assertions`, `--progress Symbol|Batch`.

## 2. Projects, libraries and packages

A `dfyconfig.toml` lists includes/excludes and options, and can inherit from a `base`. **(real, §13.6.5)**

```toml
includes = ["src/**/*.dfy"]
excludes = ["**/ignore.dfy"]

base = "../commonOptions.dfyconfig.toml"

[options]
enforce-determinism = true
warn-shadowing = true
```

Libraries: `--library x.dfy` includes code without verifying or compiling it; `dafny build -t:lib` produces a `.doo` file, "a compressed archive" containing "a fully-verified program along with metadata about how it was verified" (Dafny version and verification-relevant options such as `--unicode-char`); using it with incompatible options or another Dafny version is an error (§13.3.1). `.dtr` files record translation options so separately translated libraries link correctly. There is no registry, versioning or dependency resolution; AWS's libraries are consumed as source repositories or as their compiled target-language packages (Maven, NuGet, PyPI, crates.io).

## 3. Editor and language server

The VS Code extension uses `dafny server`, an LSP implementation ("now compliant with the LSP protocol so that it can be used with other editors, such as Helix", 4.11). Features (§14.1): as-you-type parse, resolution and verification diagnostics; hover with expanded error explanations and resource-unit statistics per assertion batch; quick fixes; counterexample display; ghost-code highlighting; gutter icons for verified / failing / stale / in-progress symbols; and since 4.10 code actions that "Insert failing implicit assertions in a "by" clause", "Insert forall statement for any forall expressions that could not be proved", and "Insert calc statement for any equality that cannot be proved".

IronFleet reported "near-real-time IDE-integrated feedback ... she typically sees feedback in 1–10 seconds". The upcoming release fixes several server hangs and a leak: "300 `verify` requests for one 10-method program peaked at 1.1 GB, and now peak at 0.3 GB" (DafnyServer), and "The language server no longer keeps the text of every version of a document in memory" (6717).

## 4. Formatter, docs, tests

`dafny format` "for now only changes the indentation of lines" (§13.6.1.9); `--check` makes it a CI gate. `dafny doc` (experimental) generates one HTML page per module from doc comments. `dafny test` runs `{:test}` methods (a method may return a failure-compatible value or use `expect`), with an HTML execution-coverage report on C# only; `{:test}` also emits xUnit `[Fact]` in C# and `#[test]` in Rust (§11.2.18). `dafny generate-tests` and `dafny find-dead-code` are verifier-driven and "under development". A style guide exists (`docs/StyleGuide`).

## 5. Verification caching and CI

The CLI constructs its Boogie execution engine with an `EmptyVerificationResultCache` (`Source/DafnyDriver/CliCompilation.cs`): every `dafny verify` re-verifies everything it is given. The language server keeps parse and resolution caches keyed by content hash (`CachingParser`, `CachingResolver`, `PruneIfNotUsedSinceLastPruneCache<byte[], …>`) and Boogie's `VerificationResultCache`, so unchanged symbols are not re-verified while editing. `{:id "..."}` lets a declaration keep its cache identity.

So projects build their own CI:

| Project | Practice |
| --- | --- |
| IronFleet | Build system "tracks dependencies across files and outsources, in parallel, each file's verification to a cloud virtual machine"; 6 h serial, 6–8 min in practice |
| AWS AuthV2 | Centralized cloud verification to remove environment variability; wall-clock from 30 to < 10 min; brittleness checks (coefficient of variation of resource count over seeds) in CI with a report reviewed on every pull request |
| AWS Encryption SDK | `dafny.msbuild` MSBuild plugin for "parallel verification tasks" (`dotnet build -t:VerifyDafny test`) |
| Dafny team | `dafny-reportgenerator` to fail builds on resource-count or variance limits |

Because files are verified only when listed, CI must verify everything (`--verify-included-files` or a project file covering all sources) and run `dafny audit --compare-report` to catch new assumptions ([verification §11](verification.md#11-auditing-how-a-project-knows-what-is-proved)).

## 6. Standard libraries

Bundled since 4.4, enabled with `--standard-libraries`, pre-verified so they "do not incur any additional verification burden". Modules (README, 2026-12): `Std.Actions`, `Arithmetic` (nonlinear-arithmetic lemma ladders usable with `--disable-nonlinear-arithmetic`), `Base64`, `BoundedInts`, `Collections` (lemmas about `seq`, `set`, `map`, `multiset`, arrays), `Concurrent`, `DynamicArray`, `FileIO`, `Frames`, `Functions`, `JSON`, `Math`, `Ordinal`, `Parsers`, `Relations`, `Strings`, `Statistics`, `Termination`, `Unicode` (Unicode 15.0 encodings), `Wrappers` (`Option`, `Result`, `Outcome`). They are not versioned separately ("updated to continue to work as Dafny itself changes"), are not available with `--unicode-char:false`, and some are target-specific (FileIO for C#, Java, JS, Go, Python; Statistics and DateTime only in C#).

## 7. AI and agent workflow

There is no official agent integration in the repo. Relevant facts:

- Errors are stable, short strings with a location and "Related location" lines; `--log-format json` gives structured results. Error message wording changed in the upcoming release from "might not hold" to "could not be proved" ("External tools that parse Dafny output may need to update their error message patterns", 3216).
- The code actions above (insert failing assertions into a `by` block, insert `calc`/`forall` skeletons) are the beginning of mechanical proof-repair steps an agent could call.
- `dafny-annotator` (dafny.org blog, June 2025) is an AI-assisted annotation tool; external work (DafnyPro, AxDafny) builds generate–verify–repair loops reaching 86–93% on DafnyBench ([verification §13](verification.md#13-agents-writing-dafny-proofs)).
- Benchmark authors had to add checks against `assume false`, `{:verify false}`, weakened `ensures`, and comment tricks; `dafny audit` covers some of these.

## 8. Releases, stability and governance

| | |
| --- | --- |
| Origin | Created by K. Rustan M. Leino at Microsoft Research (first paper 2008–2010); LICENSE still reads "Copyright (c) Microsoft Corporation", MIT |
| Maintainers | `dafny-lang` GitHub org; the most active contributors in 2024–2026 are at Amazon Web Services (AWS Automated Reasoning Group); Leino is the top contributor by commit count |
| Latest release | 4.11.0, 2025-08-25 (GitHub releases API). Master's version prefix is 4.11.1; nightly builds are published |
| Dafny 4 | Released March 2023 ("Dafny 4 is released" blog); flipped `function` to compiled-by-default, among other breaking changes |
| Cadence | 4.5.0 (2024-03-16) to 4.9.1 (2024-12-23): seven releases in 2024; 4.10.0 Feb 2025; 4.11.0 Aug 2025; none in 2026 as of 2026-12-20 |
| Activity | Commits on master: 32 (Jan 2025), 22 (Apr 2025), 11 (Jul 2025), 5 (Oct 2025), 0 (Jan 2026), 1–5/month through Oct 2026 except 20 in Apr, then 20 (Nov 2026) and 90 (Dec 2026, mostly bug fixes and `.NET 10`/dependency upgrades) (GitHub API, our count) |
| Blog | Five posts in 2025 (June–July, December), none in 2026 |
| Open issues | ~1,240 (2026-12-20); 65 open `incompleteness`, 25 open `misc: brittleness`, 3 open `logic` (soundness) |
| Stability policy | Breaking changes flagged in release notes; `--function-syntax`, `--quantifier-syntax` and `-mimicVerificationOf` exist for migration; `.doo` files refuse other Dafny versions |
| Solver pinning | Each release bundles a specific Z3 (4.12.1 from Dafny 4.0; 4.16.0 on master); proofs are validated against that version |

Other users and venues: the annual Dafny workshop (co-located with POPL; Dafny 2025 had the Rust and CakeML backend talks), teaching use (Program Proofs, MIT Press 2023; the blog's teaching posts), and industrial use at AWS (authorization engine, Encryption SDK, MPL, smithy-dafny) and, historically, Microsoft Research and VMware Research (Ironclad, IronFleet, VeriBetrKV).

## What a new language could take (options)

- **Verifier in the editor with per-assertion-batch status and resource units** as the default workflow.
- **One CLI with `audit`, `measure-complexity` and test generation built in**, rather than research scripts.
- **A verified-library artefact that records verification options and the tool version.**
- **Code actions that insert proof scaffolding** (failing assertions into `by` blocks, `calc` skeletons): agent-callable proof steps.

## What to leave (options)

- **No persistent verification cache in the CLI.** Every project at scale rebuilt one; a content-addressed proof cache (design §9.3) is the obvious alternative.
- **No package registry.** Verified libraries are copied as source or `.doo` files.
- **A project whose release cadence depends on one company's priorities.** Activity fell to near zero for most of 2026 before a December burst.

## Sources

- Dafny repo commit `44eac13`: `docs/DafnyRef/UserGuide.md` §13.1–13.6 (read in full), `docs/DafnyRef/VSCodeIDE.md` (in full), `docs/DafnyRef/Plugins.md`, `docs/DafnyRef/Attributes.md` §11.2.18; `Source/DafnyDriver/CliCompilation.cs` (empty cache), `Source/DafnyDriver/Commands/VerifyCommand.cs` (filters), `Source/DafnyLanguageServer/{Language,Caching,Workspace}/*` (caches); `Source/DafnyStandardLibraries/README.md`; `RELEASE_NOTES.md`; `docs/dev/news/*` (3216, 6717, dafny-server-verification-results, dotnet-10); `LICENSE.txt`; `Source/DafnyCore/DafnyOptions.cs` (Z3 4.16.0).
- GitHub API (2026-12-20): releases, monthly commit counts, contributors, issue counts by label.
- Dafny blog index: https://dafny.org/blog/ (fetched 2026-12-20).
- Leino, Program Proofs (MIT Press, 2023), front matter: https://program-proofs.com/
- Hawblitzel et al., IronFleet, SOSP 2015 §7.1; Chakarov et al., ICSE 2025 §V.C; AWS Encryption SDK README (dafny.msbuild).
