# Ur/Web: tooling and project health

Ur/Web is one compiler binary, `urweb`, built from source with MLton, driven by `.urp` project files, with an Emacs mode, a compile daemon and (since 2019–2020) a basic Language Server. There is no package manager, no formatter, no test framework and no REPL. The last release is dated 2020-02-09; the last commit to `master` is from 2024-03-08; the mailing list's last archived month is August 2021. In 2024–2026 one outside contributor associated with Nectry, the author's company, opened about twenty pull requests (build cleanup, SQLite fixes, a "Security Audit Fixes" branch based on an LLM-assisted report) that remain unmerged. This page records the tooling and an honest account of why a design that reached so many hard goals stayed niche.

Back to [overview](overview.md).

---

## 1. Build and install

**(real, manual §"Installation")**

```
./configure
make
sudo make install
```

Requirements: MLton ("Expect building Ur/Web with MLton to require not much less than a gigabyte of RAM"), OpenSSL and ICU development files, a C compiler, and PostgreSQL/MySQL/SQLite client libraries. The manual admits portability is rough: "Since the author is still getting a handle on the GNU Autotools that provide the build system, you may need to do some further work to get started, especially in environments with significant differences from Linux (where most testing is done)."

Packages, as checked on 2026-12-20:

| Channel | Status |
| --- | --- |
| Homebrew | `urweb` 20200209, current (formulae.brew.sh API) |
| Nix | Build rule and binary listed on the homepage; a 2026 PR (#277) updates the derivation (unmerged) |
| Debian | **Removed**: tracker.debian.org shows "REMOVED from testing" (2017-09-10 and 2019-03-09); sources.debian.org lists only `20170105+dfsg-2` in stretch. The homepage still says "Debian: in latest stable release". Issue #268 (2025-03): `sudo apt-get install urweb` → `E: Unable to locate package urweb` on Debian 12 |
| Ubuntu | Homepage says "in latest LTS release"; not verified |
| Docker | Unofficial |

## 2. Projects and libraries

A `.urp` file lists directives, a blank line, then modules; `library` includes another project ([runtime.md](runtime.md#7-ffi)). Libraries are distributed as git repositories and installed by symlinking into the compiler's library path; UPO's README installs four dependencies by cloning, `./configure`, `make`, `sudo make install`. "Officially blessed" libraries: ajaxUpload, bootstrap, email, feed, gui, meta, openid; some still on a Mercurial host listed as deprecated. There is no registry, no version solving, no lock file.

## 3. Compiler workflow and editor support

| Tool | What it does |
| --- | --- |
| `urweb P` | Build `P.exe` (whole program) |
| `urweb -tc P` | Stop after type checking: "It is often worthwhile ... because later phases of compilation can take significantly longer than type-checking alone" |
| `-dumpTypes`, `-dumpTypesOnError`, `-unifyMore` | Print inferred kinds and types, including best-effort guesses for unresolved unification variables |
| `-dumpSource` | Print the last intermediate program before a failing phase |
| `-explainEmbed` | Explain why a server value cannot be embedded in client code |
| `urweb daemon start/stop/restart` | Background process caching type-inference results per file (UNIX socket `.urweb_daemon`) |
| `urweb -startLspServer` | LSP: "basic implementations for autocompletion, hover and compiler errors"; requires `.urs` files for all modules, and "there are no prebuilt editor plugins" (manual) |
| Emacs mode, Flycheck | Syntax highlighting (also used to render the demo site), on-the-fly errors (2019) |
| `-tutorial DIR` | Literate tutorials from `.ur` files (how the official tutorial is built) |
| `-endpoints FILE` | JSON list of every HTTP endpoint |
| `-css` | Which CSS property categories each class needs |
| `-timing` | Time per compiler phase |

Compile time: "our Visit application takes about 30 seconds to compile for production use" (ICFP'15 §6). Type inference "can take a significant amount of time" (manual), which is why the daemon exists. There is no incremental native build; every build is whole-program.

Missing: formatter (issue #59, open since 2016), test runner, debugger, package manager, REPL, schema migrations (#65), documentation generator.

## 4. What users reported

### The production-user survey (POPL 2015)

"We asked developers what they saw as the biggest positive and negative points of Ur/Web. There was a clear consensus that the biggest plus was the simple model for coding client-side GUIs that interact easily with server-side code. The most mentioned pain point was the way that the Ur/Web compiler checks that server-side code does not call functions that only make sense in the client, or vice versa ... In general, improvements to error messages and performance of the compiler (which does specialized whole-program optimization) are high on our list of future priorities."

### Error messages

The PLDI paper's own caveat: erroneous metaprogram uses "can trigger hard-to-understand error messages that do use advanced concepts explicitly." Real examples from 2015 and 2025 are on [metaprogramming.md](metaprogramming.md#7-error-messages-when-inference-fails): `Can't unify record constructors` with `Have`/`Need` remainders over HTML context flags; `Couldn't prove field name disjointness` mentioning a compiler-generated `tb1_hidden_constraints`; `too-deep unification variables` on a first-order recursive function.

### The learning curve

The project's own guidance sets the audience. FAQ: "Ur/Web is designed for people who get along well with statically typed functional programming. If you don't like Haskell or ML, then you probably won't like Ur. The documentation only tries to explain concepts that won't already be familiar to Haskell and ML experts." Resources page: "Much of the reference manual is oriented toward readers with training in formal semantics, so most readers will never want to read it cover-to-cover." The official tutorial has two chapters, followed by "...and more to come!".

### Late, non-local failures

Three kinds of error arrive after type checking succeeds: sidedness (`Server-side code uses client-side-only identifier`), "too higher order" code generation (`Anonymous function remains at code generation`), and `GET` side effects. Each requires understanding a whole-program analysis.

### Most-discussed issues

| Issue | Comments | Topic |
| --- | --- | --- |
| #95 (2017, open) | 36 | "1992 Called. It wants your homepage design" |
| #106 (2017, open) | 25 | PostgreSQL UUID and timestamp-with-time-zone types |
| #146, #145 (2018) | 23, 19 | UTF-8-aware string functions |
| #38 (2016) | 21 | Reproducible binaries |
| #169 (2019) | 18 | Locations in `-dumpTypes` |
| #65 (2017, open) | 14 | Database migrations |
| #113 (2018, open) | 12 | Virtual DOM for client rendering |
| #186 (2019) | 11 | LSP |

The pattern: practical gaps (types, Unicode, migrations, site, tooling) rather than type-system complaints.

## 5. Project health as of 2026-12-20

| Signal | Value | Source |
| --- | --- | --- |
| Latest release | 20200209 | GitHub releases, homepage |
| Last commit on `master` | 2024-03-08 ("Update MySQL type conventions in C (for Booleans)") | GitHub API |
| Commits in 2021–2024 | A handful per year | GitHub API |
| Open issues + PRs | 84 (48 issues) | GitHub API |
| Stars | 853 | GitHub API |
| Mailing list | Last archived month August 2021 | http://www.impredicative.com/pipermail/ur/ |
| IRC | `#ur` on Freenode, per the resources page | Freenode is no longer the community's network (**not checked**) |
| Recent activity | 2024-11 to 2026-09: about 20 PRs and several issues from one contributor; a Nectry engineer answering issues in 2025; none merged | GitHub API |
| TechEmpower entry | Updated through December 2024; benchmarks project sunset 2026-03 | TechEmpower repo |
| Commercial use | BazQux Reader (listed since 2014); Nectry (no-code apps on Ur/Web and UPO, LLM front end, © 2026) | users page; nectry.com |

So in 2026 Ur/Web is maintained mainly as the substrate of a company's product, with public upstream activity stalled at the merge step.

## 6. Stability policy

Releases are dated snapshots; the CHANGELOG lists additions and occasional breaking changes ("Disallow wildcards in signatures", 20200209). There is no semantic versioning, no deprecation process and no edition mechanism. UPO's README notes "a working version may be required, as UPO may use features beyond what the latest release supports", so library users track `master`.

## 7. AI and agent workflow

None in the project. Indirectly: Nectry's product puts an LLM chat front end on top of typed Ur/Web components, and markets the language's guarantees as holding "regardless of LLM output" (third-party write-up, 2023); its 2026 site adds an "Agent Reliability Benchmark" comparing prompt-stated rules with rules "enforced by Nectry". PR #287 ("[wip] Security Audit Fixes", open) describes itself as based on an LLM-assisted security report.

## 8. Why it stayed niche: a cautionary account

Ur/Web reached, by 2015, several goals that are on this repository's list: mapped types with automatic proofs, typed HTML forms, typed SQL, one source compiled to native code and JavaScript, no server GC, transactional effects, and a static information-flow checker. The reasons it did not spread are mostly not about the type theory:

| Factor | Evidence |
| --- | --- |
| One maintainer, research-paced | Releases slowed after 2020; outside PRs unmerged in 2024–2026 |
| Audience limited to ML/Haskell experts by design | FAQ and resources page quotes above |
| Errors expose the encodings | Metaprogram and HTML/SQL errors print `map`, context rows, hidden constraints, unification variables |
| Important checks outside the type system | Sidedness and higher-order compilation fail late, globally, confusingly |
| Narrow domain, closed world | One app = one binary + one PostgreSQL; no in-memory state, no JS ecosystem integration beyond FFI, no migrations, no npm/HTTP-client ecosystem |
| Packaging decay | Removed from Debian since 2019 while the homepage still claims it |
| Docs | Two-chapter tutorial; a formal manual; FAQ comparisons with OPA and 2010-era frameworks |
| The flagship feature was rarely used | "production Ur/Web applications are currently making only modest use of metaprogramming" (POPL'15) |

What a designer can read from this: the hard part Ur/Web solved (inference for record metaprogramming without proofs) did not decide adoption; the surrounding ergonomics did: where errors appear, what they mention, how code crosses tiers, and whether the language fits the ecosystem around it.

## Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| Put every check users trip over in the type checker, with local errors | Errors at the call site | Richer types (sidedness, compilability) |
| Error messages phrased in the user's vocabulary, not the encoding's | The encodings stay hidden | Per-library error customisation |
| Whole-program optimising compiler with a separate fast `-tc` mode and a type-inference daemon | Fast feedback despite slow builds | Two modes to keep consistent |
| LSP requiring interface files for non-edited modules | Responsive editor | Every module needs a hand-written interface |
| A library ecosystem and package manager from day one | Adoption | Engineering outside the language core |

## Sources

- Ur/Web manual (`doc/manual.tex`): installation, command-line options, daemon, LSP.
- CHANGELOG in https://github.com/urweb/urweb (20170720–20200209 entries).
- GitHub API, 2026-12-20: repository metadata, commits, tags, releases, issues and PRs (#38, #59, #65, #95, #106, #113, #145, #146, #169, #186, #263–#291).
- Homepage frames http://www.impredicative.com/ur/main.html, `resources.html`, `libraries.html`, `users.html`, `faq.html`; mailing-list archive index http://www.impredicative.com/pipermail/ur/.
- POPL 2015 §4.2 (survey, metaprogramming use); PLDI 2010 §8 (error messages); ICFP 2015 §6 (compile time).
- Packaging: https://tracker.debian.org/pkg/urweb, https://sources.debian.org/api/src/urweb/, https://formulae.brew.sh/api/formula/urweb.json.
- UPO README, https://github.com/achlipala/upo.
- Nectry, https://nectry.com/research/; LinkedIn write-up "Nectry: a Better Solution for No-Code Custom Web Apps" (2023, via search result summary only).
