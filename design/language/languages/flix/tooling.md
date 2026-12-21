# Flix: tooling

Flix ships as one JAR (`flix.jar`) that is compiler, build tool, package manager, test runner, formatter, documentation generator, REPL and language server. Editors talk to the real compiler, so "there is always a 1:1 correspondence between the Flix language and what is reported in the editor" (book introduction). Packages are source archives published as GitHub releases, resolved with minimal-version selection, pinned by a `packages.lock` of SHA-256 digests, and compiled inside **security contexts** that limit what a dependency may do; an `effects.lock` records each dependency's public type-and-effect signatures so that a silently widened effect fails the build. There is no content-addressed codebase store, and the language is pre-1.0 with breaking changes in minor releases. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from the cited source, **(sketch)** when written for this page and not compiled.

---

## The CLI

**(real, book `build-and-packages.md`)**

| Command         | Description                                             |
|-----------------|---------------------------------------------------------|
| `init`          | creates a new project in the current directory.         |
| `check`         | checks the project for compiler errors.                 |
| `run`           | runs `main` in the project.                             |
| `test`          | runs all tests in the project.                          |
| `doc`           | generates API documentation for the project.            |
| `format`        | formats the source code of the project.                 |
| `stat`          | prints statistics about the project.                    |
| `build`         | compiles the entire project.                            |
| `build-classes` | compiles the project to Java class files.               |
| `build-jar`     | builds a JAR-file from the project.                     |
| `build-fatjar`  | builds a JAR-file with all dependencies bundled.        |
| `build-pkg`     | builds a Flix package (an fpkg-file) from the project.  |
| `clean`         | removes the `build` and `artifact` directories.         |
| `install`       | adds Flix packages to the dependencies.                 |
| `upgrade`       | changes the versions of Flix package dependencies.      |
| `remove`        | removes Flix packages from the dependencies.            |
| `outdated`      | shows dependencies which have newer versions available. |
| `release`       | releases a new version of the project to GitHub.        |

`Main.scala` also has `repl`, `lsp`, `lsp-vscode`, `eff-lock` and `eff-check`. The REPL keeps the project in memory and recompiles incrementally, and the book recommends it over shell commands for speed. `stat` reports how many definitions are pure, effectful or effect polymorphic. **(real, book `checking-running-and-testing.md`)**

```
<unnamed> 0.1.0

2 files, 5 lines: 4 code, 1 comment, 0 blank.
0 modules, 2 defs: 0 pure, 2 effectful, 0 effect polymorphic.
0 types, 0 traits, 0 instances, 0 effects.
```

`init` creates `flix.toml`, `src/Main.flix`, `test/TestMain.flix`, a README, a license, a `.gitignore` and a GitHub Actions workflow that reads the Flix version from the manifest.

## Projects and modules

A project is a directory with `flix.toml`; sources are found in `*.flix`, `src/**` and `test/**` at any depth. Modules are hierarchical, private by default (principle 11), declared once (no reopening), and a `pub mod A.B` must live in `src/A/B.flix`. Uses are explicit; there are no wildcard imports because of principle 23, "Declaration Monotonicity": "Adding a new declaration to a program should neither change its original semantics nor render it illegal."

## Packages, security contexts and effect locks

### Declaring dependencies

Three kinds: Flix packages from GitHub, Maven artifacts, JAR files from a URL. **(real, book `using-dependencies.md`, `versions-and-upgrades.md`)**

```toml
[dependencies]
"github:flix/museum-giftshop" = { version = "2.0.2", mount = "giftshop" }
"github:flix/museum"          = { version = "4.0.0", mount = "museum", security = "unrestricted" }

[mvn-dependencies]
"org.apache.commons:commons-lang3" = "3.12.0"
```

A Flix package is reached through its **mount**, a name chosen by the consumer: `use giftshop::Giftshop`. Only declared dependencies are reachable; transitive ones are built but not in scope. A package is "essentially a zip-file of the source code", compiled by every consumer.

### Version selection

"Flix builds a package at the greatest version that anything in the dependency graph requires, which is the least version that satisfies every dependent" (book `versions-and-upgrades.md`). This is **minimal version selection** (Go's algorithm): a declared version is a lower bound within one major version. One version per package; two majors in one graph is an error that names each requirer. `packages.lock` records SHA-256 digests of every manifest and package file read, and a later build "refuses to compile a dependency that is no longer the same". The lock does not cover Maven or URL JARs.

### Security contexts

Covered in detail on [effects](effects.md#11-effects-as-a-security-boundary-for-dependencies). **(real, book `trusting-dependencies.md`)**

| Security Context  | Java Interop | Unchecked Casts | The `IO` Effect |
|-------------------|--------------|-----------------|-----------------|
| `paranoid`        | Forbidden    | Forbidden       | Forbidden       |
| `plain` (default) | Forbidden    | Forbidden       | Allowed         |
| `unrestricted`    | Allowed      | Allowed         | Allowed         |

The warning: "Even building or compiling code that includes `unrestricted` dependencies can by itself expose us to a supply-chain attack." Flix runs no user code at compile time, so the build-time exposure presumably comes from Maven/JAR dependencies of `unrestricted` packages (my reading; the book does not explain).

### Effect locks (experimental)

`eff-lock` hashes the type-and-effect signature of every public function of every declared dependency into `effects.lock`; `eff-check` compares. **(real, book `locking-effects.md`)**

```toml
[packages."github:flix/museum-clerk".defs]
"Clerk.welcomeVisitor" = "sha256:527d67f451945e784feca592a8e17b91f2a5152039171ce326efbdd200a01015"
"Clerk.work" = "sha256:527d67f451945e784feca592a8e17b91f2a5152039171ce326efbdd200a01015"
```

```
@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@
@  WARNING! YOU MAY BE SUBJECT TO A SUPPLY CHAIN ATTACK!  @
@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@
            ~~ Signatures have changed! ~~

These declarations are not the ones that were locked. A dependency may now
be able to do things it could not do when you locked it.

  github:flix/museum-giftshop:
    Giftshop.buyGift
      def buyGift(): Unit \ IO

Do not build or run this project until you know why. Find out who published
the version you are building, and what changed in it.
```

"The `packages.lock` file … catches a version whose files are no longer the ones we downloaded. The [`effects.lock`] catches a version that does more than the one we took on." `eff-check` exits 1 on change, for CI. The OOPSLA 2026 paper "Fighting Supply Chain Attacks with Effect Systems" is the research write-up (not read; see [effects](effects.md#11-effects-as-a-security-boundary-for-dependencies)).

This is directly comparable to what the brief calls "IAM policies inferred from types": a reviewed, committed record of what each component may do, derived from types, that fails closed when it widens.

### Publishing

`release` builds `package.fpkg`, uploads it and `flix.toml` to a GitHub release tagged `vX.Y.Z`, using a token with `Contents` write access. The manifest's `version` must match the tag; `flix` is the minimum compiler version. There is no central registry: "A package is named by the repository it is published from, and by nothing else."

## Editors and the language server

The VS Code extension downloads the compiler and runs it as a language server; `flix lsp` serves any LSP client (Neovim plugin `flix/nvim`, Emacs `flix-mode`, Spacemacs layer). Features listed in the book: semantic highlighting, diagnostics, completion (context-aware, type-directed hole completion), snippets, inlay hints (including "missing effects", 0.69), hovers that show "the type and effect" of any expression, go to definition, find references, rename, formatting, code lenses to run `main` and tests, document and workspace symbols. **Typed holes** support completion by type. **(real, book `holes.md`)**

```flix
def main(): Unit \ IO =
    let s: String = "Hello World";
    let n: Int32 = s?;
    println("The length of ${s} is ${n}!")
```

"If we place the cursor on `s?` and ask for auto-completion suggestions, Flix will suggest: `String.length(s: String): Int32` …".

Known limits: workspace mode only; loading the standard library "takes a few seconds" at startup. The GraalVM native-image build of the compiler (0.76, experimental) starts and type-checks faster but cannot run programs (`docs/GRAAL.md`).

## Formatter and documentation

`format` rewrites files in place (a Wadler–Lindig pretty printer since 0.79) and refuses to touch files that do not compile. `doc` generates HTML API docs with themes, type links, source pages and documentation-coverage reporting (0.78–0.80). The standard library docs are at https://api.flix.dev/.

## Compiler messages

Five principles (26–31) govern messages: summary / message / explanation structure; "Straight to the Point" ("Duplicate definition: 'foo'" not "The definition 'foo' is defined twice"); no blame ("Unexpected foo" over "Illegal foo"); split generic errors into specific ones; relate to other languages. Every error on these pages follows the format: a coded header (`-- Type Error [E6217] ---`), a `>>` summary, the source span with an underline label, and an `Explanation:`. 0.68 (February 2026) "Significantly improved error messages across the board"; 0.80 improved "how types and effects are printed in error messages".

## AI and agent workflow

Two explicit artifacts. The book has a page "For LLMs" listing every syntax change since the papers (`&` → `\` for effects, `do` removed, `with handler`, `Read[r]`/`Write[r]` replacing region effects, mounts with `::`, arity in `inject`) with ❌/✅ pairs, and tells models to read https://api.flix.dev rather than unpack the JAR. **(real, book `for-llms.md`)**

```
When generating Flix code, always prefer the syntax described in this book over
any syntax you may have seen in research papers, talks, or blog posts.
```

And the repository has an LLM contribution policy: PRs over 50–100 lines must be discussed first, contributors must have "read and understood all code", and "If you open an LLM generated pull request, please add at least one sentence written by yourself" (`docs/LLM-POLICY.md`). The VS Code extension's hover of type-and-effect and the `stat` command are the tools an agent would use to inspect effects; there is no machine-readable effect or call-graph export documented.

## Codebase store

None. Code lives in files; identity is module path plus name; packages are versioned source archives pinned by hash. Compared with Unison or Ship there is no content-addressed definition store, no structural diff gate, and no hash-per-definition caching. The closest thing is `effects.lock`, which hashes signatures per definition.

## Stability policy

Principle 4, "One Language": no feature flags, no compiler plugins, no dialects. But Flix is at 0.x and "its own minor releases may change the language" (book `publishing-a-package.md`). In the last three months of 2026 the module system, package manager, polymorphic effects, sub-effecting and region effects all changed, and the "For LLMs" page exists because old code stops compiling. There is no edition mechanism and no automated migration tool documented. The compiler has no warnings to deprecate through; `@Deprecated` and `@Experimental` are documentation annotations.

`docs/PROJECTS.md` lists open research directions, which indicate where the language may go: fluent/protocol APIs with type-level state, general type qualifiers, user-defined set kinds, controlling variable capture for `spawn`, abortive and tail-resumptive handler optimization, a WebAssembly backend ("WebAssembly does not provide a garbage collector, which complicates running larger programs"), a compile-time interpreter "restricted to pure expressions … and use a step counter to guarantee termination", semantic grep, and a QuickCheck framework.

## Options

| Option | Gain | Cost |
| --- | --- | --- |
| One binary for compiler, build, packages, LSP | No tool drift; diagnostics identical everywhere | A large JVM process; slow startup without the native build |
| Effect signatures locked per dependency | Supply-chain changes become reviewable diffs; a model for permission diffs on deploy | Only meaningful with security contexts closing the escape hatches |
| Minimal version selection + digest lock | Reproducible, predictable upgrades | One version per package; major-version conflicts must be fixed upstream |
| A "for LLMs" changelog page | Cheap mitigation for models trained on old syntax | Must be maintained by hand |
| Source-only packages from GitHub releases | No registry to run; security checks on source | Dependent builds recompile everything |

## Sources

- Book (`https://github.com/flix/book`, all chapters read): `getting-started.md`, `build-and-packages.md`, `creating-a-project.md`, `checking-running-and-testing.md`, `building-artifacts.md`, `using-dependencies.md`, `versions-and-upgrades.md`, `trusting-dependencies.md`, `locking-effects.md`, `publishing-a-package.md`, `tools.md`, `vscode.md`, `test-framework.md`, `holes.md`, `declaring-modules.md`, `using-modules.md`, `for-llms.md`
- Compiler repository (`https://github.com/flix/flix`, `872d75c`): `main/src/ca/uwaterloo/flix/Main.scala` (command list), `docs/CHANGELOG.md`, `docs/GRAAL.md`, `docs/LLM-POLICY.md`, `docs/PROJECTS.md`, `docs/DIDYOUKNOW.md`
- Website FAQ (LSP, REPL): https://github.com/flix/flix.dev/blob/master/src/pages/faq.astro
- Madsen, Onward! 2022 (principles 4, 11, 23, 26–31)
- Not read: https://arewefast.flix.dev/; Madsen et al., "Fighting Supply Chain Attacks with Effect Systems", OOPSLA 2026, https://doi.org/10.1145/3839494
