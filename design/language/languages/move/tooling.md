# Move: tooling

Each dialect ships one CLI that compiles, tests, proves (Aptos), formats, lints, publishes and upgrades: `aptos move …` and `sui move …` / `sui client …`. Packages are directories with a `Move.toml` manifest and **named addresses** (symbolic addresses bound at build or publish time). Publishing is an on-chain transaction that runs the bytecode verifier and, for upgrades, a compatibility check, so the "package manager" is partly the chain itself. Editors get language servers from both vendors, formatters exist for both, and since 2026 both provers ship agent integrations (an MCP service and Claude Code plugins). There is no content-addressed code store: code is identified by account or package address and module name. Back to [overview](overview.md).

Snippets are **(real)** (copied or lightly abridged from the cited source) or **(sketch)**.

## Command lines

**(real, Aptos Move Book, "CLI Overview")**

1. `aptos move init` — scaffold a new package.
2. `aptos move compile` — compile sources to bytecode.
3. `aptos move test` — run unit tests; add `--coverage` to record line coverage.
4. `aptos move lint` and `aptos move fmt` — style and quality gates before commit.
5. `aptos move publish` (or `deploy-object` for code objects) — push to a network.
6. `aptos move run`, `view`, or `simulate` — invoke the published code.

| Task | Aptos | Sui |
| --- | --- | --- |
| Build | `aptos move compile` | `sui move build` |
| Test | `aptos move test [--coverage]` | `sui move test [--coverage]` |
| Prove | `aptos move prove` (installs Boogie + Z3 via `aptos update prover-dependencies`) | `sui-prover` (separate tool) |
| Format | `aptos move fmt` (`movefmt` by MoveBit) | `prettier-plugin-move` (Mysten) |
| Lint | `aptos move lint` | Built-in linters, `[lints]` table in `Move.toml` (2026) |
| Publish | `aptos move publish`, `deploy-object`, `upgrade-object` | `sui client publish`, `sui client upgrade` |
| Inspect | `disassemble`, `decompile`, `verify-package` | `sui move disassemble` |
| Docs | `aptos move document` (docgen includes specs) | Docgen crate in the Sui fork (`move-docgen`; CLI flag not checked) |
| Simulate, profile gas | `aptos move simulate`, gas profiling | Gas profiling in tests, `SimulateTransaction` RPC |

`--language-version` selects the language (Aptos default 2.3, latest 2.4); `--override-std` pins the framework to `mainnet`/`testnet`/`devnet`.

## Packages and manifests

**(real, Aptos Move Book, "Modules, Packages, and Imports")**

```toml
[package]
name = "AName"
version = "0.0.0"
license = "Apache 2.0"

[addresses]
address_to_be_filled_in = "_"
specified_address = "0xB0B"

[dependencies]
# Local dependency
LocalDep = { local = "projects/move-awesomeness", addr_subst = { "std" = "0x1" } }
# Git dependency
MoveStdlib = { git = "https://github.com/aptos-labs/aptos-framework", subdir="move-stdlib", rev = "mainnet" }

[dev-addresses] # For use when developing this module
address_to_be_filled_in = "0x101010101"
```

Aptos adds `upgrade_policy = "compatible" | "immutable"` under `[package]`. A `"_"` address is filled in at publish time.

Dependencies are git repositories, local paths, or (Aptos) on-chain packages fetched by address. Sui adds the Move Registry (`mvr`) for named on-chain packages, and a rule that a package's framework dependency is implicit. Versions are git revisions; there is no semver resolution. Aptos requires every dependency's upgrade policy to be "stronger or equal" to the package's own.

## Publishing as a type-checked deploy

Publishing runs on chain: the bytecode verifier, the linker ("usage of external types in a module are consistent with their declarations"), and for upgrades the compatibility checker. A failing check aborts the publish transaction. Sui publishing returns an `UpgradeCap` object; upgrading is a hot-potato protocol inside one transaction (see [storage.md](storage.md#sui-every-upgrade-is-a-new-package)). Aptos `verify-package` checks that published bytecode matches local source; `--save-metadata` stores source and metadata on chain.

## Testing

`#[test]` functions run in an in-process VM with a test framework adapter. **(real, Aptos Move Book, "Unit Tests")**

```move
module 0x42::example {
  #[test]
  #[expected_failure]
  public fun this_test_will_abort_and_pass() { abort 1 }

  #[test]
  #[expected_failure(abort_code = 0, location = Self)]
  public fun test_will_error_and_fail() { 1/0; }   // arithmetic error, not abort code 0

  #[test]
  #[expected_failure(vector_error, minor_status = 1, location = Self)]
  fun borrow_out_of_range() { /* ... */ }
}
```

`expected_failure` can also name `arithmetic_error`, `vector_error`, `out_of_gas` or a `major_status`. Sui's `test_scenario` simulates a sequence of transactions with different senders, and `std::unit_test::destroy` lets tests drop linear values. **(real, Sui Move Book sample `package-upgrades.move`)**

```move
#[test, expected_failure(abort_code = EVersionMismatch)]
fun test_version_mismatch_fail() {
    let ctx = &mut tx_context::dummy();
    let mut counter = Counter { id: object::new(ctx), version: 1, value: 0 };
    counter.increment();
    abort
}
```

Test-only code is excluded from publishable builds by construction: on Sui, "Enabling any mode (including test) mean the build is not publishable."

## Editors and language servers

| Editor support | Maintainer | Notes |
| --- | --- | --- |
| "Move on Aptos" VS Code / Cursor extension | Aptos Labs | Semantic highlighting, go to definition, rename, inlay hints, diagnostics, `movefmt`, run tests, "Check modules and functions with Move Prover"; nightly pre-releases |
| `mysten.move` VS Code extension (`move-analyzer`) | Mysten Labs | Language server for Sui Move |
| IntelliJ plugin | MoveFuns (community) | "does not support Move 2024 edition" per the Sui book |
| Emacs `move-mode`, Zed extension | Community | |

## AI and agent workflow

Both provers ship agent integrations, and the Aptos prover team reports results with them.

| Tool | What it does |
| --- | --- |
| Move Prover MCP service and Claude plugin (Aptos, 2026) | "The prover is now a tool that an AI coding agent (Claude Code, in our case) can call directly" (prover lead's 2026 write-up) |
| MoveFlow plugin | Skills, hooks that "parse the file, check its specification expressions, reject deprecated Move 1 constructs, and format the source" after every edit, and WP inference via MCP (inference paper) |
| Sui Prover Claude Code plugin | `/plugin install sui-prover@sui-prover`; `/sui-prover` writes specs and debugs failures |
| `move-prover/CLAUDE.md` in `aptos-core` | Agent-facing developer guide: pipeline, flags, "Do NOT run the prover many times just to grep a single detail" |

Concrete practices from the inference paper's scoring that transfer to any verified language: re-check every agent claim with "a fresh checker process outside the agent's workspace", forbid weakening constructs (`pragma verify = false`, partial aborts, invented preconditions), and measure completeness with mutants the agent never sees.

## Stability policy

| Aspect | Aptos | Sui |
| --- | --- | --- |
| Language versions | Numbered (2.0 … 2.4), features marked "_Since language version 2.n_"; bytecode versions gated by on-chain feature flags | Editions (`2024`, earlier `2024.beta`/`legacy`) chosen per package |
| Breaking changes | "Move 2 is generally backwards compatible with Move 1"; one fix made previously accepted programs fail (`acquires` checks across call-graph cycles, 2.0) | Edition migration tool (`sui move migrate`, per the 2024 migration guide) |
| Framework | Upgraded by on-chain governance ("compatible" policy, exempt from the dependency-policy rule) | System packages upgraded at epoch boundaries by protocol version |
| Spec language | "Should be considered evolving … MSL is not running in production" | Sui Prover specs are Move functions; format changed in 2026 (`#[mode(spec)]`) |
| Release cadence | Aptos CLI and node releases roughly every few weeks (v1.49.x–v1.50.2 in Oct–Dec 2026) | Weekly devnet/testnet, mainnet releases with protocol version bumps (143–147 in Nov–Dec 2026) |

## Codebase store

None. Code identity is `(address, module name)`; packages on Sui are immutable objects with ids, and upgrades link versions. Neither dialect hashes code for identity or caching; closures stored on Aptos refer to functions by name. Source verification (Aptos `verify-package`, Sui source verification services) compares rebuilt bytecode with what is on chain.

## Options a new language could take

| Option | Gain | Cost |
| --- | --- | --- |
| Deploy = publish of verified bytecode with an on-target compatibility check | The deploy target, not the developer's machine, decides whether a change is safe | Upgrades that need data migration must be expressed as new code + versioned state |
| Prover inside the main CLI and IDE | Specs stay alive | Solver dependencies in every toolchain |
| Named addresses bound late | One source builds for several deployments | A second naming layer next to module names |
| Test-only/spec-only code excluded by a mode lattice that blocks publishing | No test helper reaches production | None significant |
| Agent hooks that check spec syntax on every edit, plus an MCP-exposed verifier | Cheaper agent iterations; fewer wasted solver runs | Tool maintenance across agent platforms |

## Sources

- Aptos Move Book: [cli](https://aptos-labs.github.io/move-book/cli.html), [cli-develop](https://aptos-labs.github.io/move-book/cli-develop.html), [cli-deploy](https://aptos-labs.github.io/move-book/cli-deploy.html), [cli-run](https://aptos-labs.github.io/move-book/cli-run.html), [unit-testing](https://aptos-labs.github.io/move-book/unit-testing.html), [modules-and-packages](https://aptos-labs.github.io/move-book/modules-and-packages.html), [prover-guide](https://aptos-labs.github.io/move-book/prover-guide.html), [move-versions](https://aptos-labs.github.io/move-book/move-versions.html)
- Aptos docs: [Formatting Move Contracts](https://aptos.dev/build/cli/formatting-move-contracts), [Move VSCode Extension](https://aptos.dev/build/smart-contracts/move-vscode-extension), [Compiler](https://aptos.dev/build/smart-contracts/compiler_v2)
- Sui Move Book: [ide-support](https://move-book.com/before-we-begin/ide-support), [move-2024](https://move-book.com/before-we-begin/move-2024), [2024-migration-guide](https://move-book.com/guides/2024-migration-guide), [package-upgrades](https://move-book.com/programmability/package-upgrades), [testing](https://move-book.com/testing/); Move Reference [modes](https://move-book.com/reference/modes)
- Sui release notes (Move.toml `[warnings]`/`[lints]`, protocol versions): `gh release view mainnet-v1.85.2 / v1.86.1 -R MystenLabs/sui`
- Prover agent material: `aptos-core/third_party/move/move-prover/CLAUDE.md`, `doc/higher-order-paper-26/one-pager.md`, `doc/inference-paper-26/v2/skills.tex`; Sui Prover README and `skills/sui-prover/SKILL.md`: https://github.com/asymptotic-code/sui-prover
- [Resources paper](https://arxiv.org/abs/2004.05106) §6 (linker, tooling)
