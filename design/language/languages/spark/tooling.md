# SPARK (and Ada): tooling

SPARK's tooling is a conventional file-based Ada tool chain with one unusual component: a prover (`gnatprove`) that runs as a build step, keeps per-check results, can replay them from session files or TOML "proof manifests", and shares them through a file or memcached cache. Projects are GNAT project files (`.gpr`) built with `gprbuild`; Alire is the community package manager and toolchain installer (it ships `gnatprove` as a crate); GNAT Studio and the VS Code "Ada & SPARK" extension (on the Ada Language Server) are the editors. There is no codebase store, no content addressing and no structural diffing; proof results are keyed by files, subprograms and prover settings. The SPARK repository itself now carries an `AGENTS.md` and agent skills for its developers.

Back to [overview](overview.md).

**(real)** marks commands, file formats and output copied from the SPARK User's Guide (UG) or repository; **(sketch)** marks examples written for this page.

---

## 1. Build and packages

| Tool | Role |
| --- | --- |
| GNAT project files (`.gpr`) and `gprbuild` | Declare sources, switches, object directories; `package Prove is ... end Prove;` holds GNATprove switches |
| Alire (`alr`) | Community package manager and toolchain manager. 2.1.x in 2026; crates `gnat_native` (GNAT FSF 15.x/16.1), `gprbuild` 26, `gnatprove` 16.2.0, `sparklib` 16.1.0 |
| GNAT Pro / SPARK Pro | Commercial, yearly numbered releases (26 current, 27 documented on the "wavefront"), with support and qualification kits |

Adding SPARK to an Alire project **(real, Alire crate page)**:

```text
alr with gnatprove
alr gnatprove
```

The Alire `gnatprove` crate "is not representative of any specific SPARK Pro release": it is built from "an intermediate commit of SPARK Pro" (crate page), so community users track the development line, not a numbered release.

## 2. Editor and IDE

GNAT Studio has SPARK menus (prove file/subprogram/line/region, show report, show generated globals, display counterexample paths inline, generate a test from a counterexample). The VS Code "Ada & SPARK" extension launches GNATprove from the Command Palette and, with SPARK Pro 26.0 or later, opens the SARIF report automatically (AdaCore IDE 2026 release notes, via search). Both use the Ada Language Server (built on Libadalang) for navigation; proof is a separate process, not part of the language server.

## 3. gnatprove: modes, levels, scopes

**(real, UG "How to Run GNATprove")**

```text
gnatprove -P my_project.gpr --mode=check -j0
gnatprove -P <projectfile> --level=2
gnatprove -P <projectfile> --level=2 --timeout=0 --memlimit=0 --steps=1234
gnatprove -P my_project.gpr --level=3 --generate-manifest-dir=proof/manifest
```

| Switch | Purpose |
| --- | --- |
| `--mode=check|check_all|flow|prove|all` | How far the pipeline runs; maps onto the levels ([levels](levels.md)) |
| `--level=0..4` | Preset prover list, timeout, memory limit, counterexamples |
| `--prover=cvc5,z3,altergo,colibri` | Provers; tried in order, or raced with `-j` (staggered since SPARK 27) |
| `--steps`, `--timeout`, `--memlimit` | Budgets; steps are machine-independent |
| `--proof=per_check|per_path|progressive[:all|:lazy]` | VC splitting strategy |
| `--limit-subp`, `--limit-line`, `--limit-region`, `--limit-name` | Prove one subprogram, line or region, including inside a given generic instance |
| `--replay`, `--proof-manifest-dir` | Reuse recorded results/settings |
| `--memcached-server=file:<dir>` or `host:port` | Share results between runs and machines |
| `--counterexamples=on|off`, `--ce-steps`, `--check-counterexamples` | Counterexample generation and validation |
| `--report=provers`, `--output-header` | Per-check prover and cache provenance; run metadata |
| `-W`, `-A`, `-D`, `--warnings=error` | Enable, suppress, or promote warning categories (SPARK 26) |
| `--explain=E00NN` | Long explanation of an error code |
| `--flow-show-gg` | Print generated `Global` contracts |
| `--no-global-generation` | Warn where a non-null `Global` had to be generated |

## 4. Results, caching and replay

`gnatprove` writes `gnatprove.out` (summary table, per-unit and per-subprogram results), `gnatprove.sarif`, and per-subprogram Why3 session files; see [verification §13](verification.md#13-the-proof-report-as-an-auditable-artifact). Three reuse mechanisms coexist **(real, UG "Sharing Proof Results")**:

| Mechanism | What is stored | Trade-off stated in the UG |
| --- | --- | --- |
| Session files (`why3session.xml`) | Per-VC prover results and proof attempts | "more precise, resulting in faster proof replay, but their precision and XML syntax make evolution of these files noisy in version control" |
| Proof manifests (`.toml`, SPARK 27) | Per-subprogram prover settings that reproduce a successful run | "more readable, compact, and less likely to produce version control noise, but are less precise" |
| Cache (`--memcached-server`) | Conclusive prover results keyed by VC and limits | "Only conclusive results are cached"; raising `--timeout` or `--memlimit` invalidates them |

A manifest rule **(real, UG "Manifest File Format")**:

```toml
[[rule]]
path = "Hashtbl.M.Model"
kind = "function"
profile = "(_ : Hashtbl.Cell_Arr) return Hashtbl.M.FS.Set"
hierarchical = true
provers = ["z3", "alt-ergo"]
steps = 500
timeout = 10
memlimit = 2000
level = 3
```

Rules are hierarchical by default (a rule on a package applies to everything inside), the most specific rule wins, and options are never merged between rules. Identities are Ada paths plus a profile string, not content hashes: renaming a subprogram orphans its rule, and the cache, keyed on VCs, is what survives refactors.

## 5. Messages and explain codes

Messages follow a compiler-like layout with caret ranges, a reason line and a "possible fix" line **(real, `ug__ownership_transfer/test.out`)**:

```text
 error: dereference from "X" is not readable
--> ownership_transfer.adb:13:15
   13 |       X.all := X.all + 1;  --  illegal
      |                ~~^~~
      + object was moved at line 11 [E0010]
   11 |       Y := X;
      |            ^
      + launch "gnatprove --explain=E0010" for more information
```

Each `E00NN` code has a Markdown explanation in `share/spark/explain_codes/` with an illegal example, the rule (with an RM link) and one or more fixes; there were 48 in the repository on 2026-12-18. SPARK 26 started printing a success message with the count of proved checks instead of exiting silently.

## 6. Team workflows

The UG describes four workflows: zero messages (justify everything), results committed to configuration management, results exported to a quality dashboard (SonarQube, SQUORE, GNATdashboard), and session files or manifests committed and replayed. Justifications live in source (`pragma Annotate`) next to the check they silence, with a reason string that reaches the report; useless justifications warn. Nightly runs on a server update session files centrally "to avoid version control conflicts".

## 7. Testing and adjacent tools

| Tool | Use with SPARK |
| --- | --- |
| GNATtest | Unit-test harness generation; can turn a counterexample into a test |
| GNATfuzz | Fuzzing; used by GNATprove to find counterexample candidates |
| GNATstack | Static worst-case stack usage (SPARK does not analyse stack exhaustion) |
| GNATcheck | Coding-standard rules beyond the SPARK subset |
| GNATmetric | Counts SPARK lines for the stone level |
| GNAT SAS (formerly CodePeer) | Bug-finding static analysis for non-SPARK Ada |

## 8. AI and agent workflow

The SPARK repository has an `AGENTS.md` (2026) with conventions for coding agents working on GNATprove itself (test naming `<issue>__<topic>`, "do not start multiple `./run-tests` processes concurrently", developer-guide routing by subsystem) and a `skills/` directory with three skills: `explain-code` (adding an `E00NN` explanation), `test-creator`, and `validate-explain-codes`. These are for developing the tool, not for users proving programs.

For users, the public signal is benchmarks: an Ada Forum thread from August 2026 reports a community SPARK track for the "vericoding" benchmark, with 26 specifications translated from Dafny and 25/26 solved by a 30B-parameter model run locally (forum post title; not read in full). The properties that make SPARK convenient for an agent loop are the same that make it convenient for humans: every unproved check is a located message with a reason, counterexamples are validated before display, `--limit-subp` re-proves one subprogram, and the cache makes re-runs cheap.

## 9. Stability policy

SPARK is versioned with GNAT Pro (yearly major numbers). Release notes have an "Incompatible Changes" section; SPARK 26 lists SPARKlib renames (`Append_Vector`, `Insert_Vector`) and a change in the meaning of `"="` on container models that "might affect provability". The SPARK RM evolves with each release (new aspects such as `Exit_Cases`, `Modifies`, `'At`), and the RM's introduction still carries outdated restrictions ([type-system](type-system.md#what-spark-removes-from-ada)). Proofs are not guaranteed stable across prover versions; step counts and manifests are the mechanism for reproducing a given run.

## What to take (options)

- **Proof as a build step with machine-independent budgets (steps), a shared cache of conclusive results, and per-entity settings files** for replay in CI. Cost: identities by path break on renames; the target's content-addressed store could key all three by hash instead.
- **Explain codes with illegal example, rule link and fix**, kept as data in the repository and validated by a skill/tool.
- **Messages with "possible fix" lines** naming the contract or invariant to add: the closest existing design to an agent-oriented verification diagnostic.
- **Reporting where each result came from** (prover, cache, limits hit): useful for verdict provenance.

## What to leave (options)

- File-and-path identities for proof results.
- Two overlapping replay mechanisms (sessions and manifests) with different precision.

## Questions it raises

- SPARK proves per subprogram and caches per VC. If the target caches proofs by content hash with signature-hash early cutoff ([§9.3](../../design.md#93-caching-and-early-cutoff)), what is the unit: the law, the definition, or the VC?
- Should proof budgets (steps, timeouts) be part of a definition's hashed identity, as manifests make them part of a subprogram's replay recipe?

## Sources

All read 2026-12-20.

- SPARK repository (`AdaCore/spark2014`, commit `a9c89d7`): `README.md` (community install via Alire and GNAT-FSF-builds), `AGENTS.md`, `skills/explain-code/SKILL.md`, `skills/test-creator/SKILL.md`, `share/spark/explain_codes/` (48 files), `docs/develguide/ownership_checking.rst`.
- UG source (`docs/ug/en/source/`): `how_to_run_gnatprove.rst` (modes, limits, provers, levels, manifests, GNAT Studio menus), `how_to_use_gnatprove_in_a_team.rst` (workflows, warnings, justifications, sessions, manifests, cache), `how_to_view_gnatprove_output.rst` (report, SARIF, messages), `stone_level.rst` (GNATmetric), `usage_scenarios.rst` (GNATstack).
- SPARK 26 and 27 release notes: https://docs.adacore.com/live/wave/spark2014-release-notes/html/spark2014_release_note/index.html
- Alire crate `gnatprove`: https://alire.ada.dev/crates/gnatprove; Alire 2.1.0 release: https://github.com/alire-project/alire/releases/tag/v2.1.0 (via search summary).
- AdaCore IDE 2026 release notes (VS Code commands, SARIF, quarterly releases): https://docs.adacore.com/live/wave/IDE-release-notes/html/IDE_release_notes/relnotes_2026.html (via search summary; not opened).
- Ada Forum, "SPARK is now in the vericoding benchmark - 25/26 with a 30B model on a desktop": https://forum.ada-lang.io/t/spark-is-now-in-the-vericoding-benchmark-25-26-with-a-30b-model-on-a-desktop/4697 (title and search snippet only).
