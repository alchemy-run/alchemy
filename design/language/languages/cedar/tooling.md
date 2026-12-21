# Cedar: tooling

Back to [overview](overview.md).

Cedar ships a CLI (`cedar`) covering authorization, evaluation, validation, formatting, template linking, format translation, partial authorization, a JSON test runner and symbolic analysis; a policy formatter; a language server; a Wasm package for JavaScript; a Lean-backed analysis CLI (`cedar-lean-cli`); a benchmarking tool; an online playground; and, as hosted policy store, Amazon Verified Permissions. Language changes go through an RFC process with experimental Cargo features and a stabilization rule that requires the Lean model and differential tests to be updated. Versions are split: a **language version** (4.7) distinct from the SDK version (4.16.0), with language-breaking changes starred in the changelog.

Snippets are **(real)** or **(sketch)**.

---

## 1. The `cedar` CLI

**(real)** `cedar-policy-cli/src/command.rs` (doc comments of the subcommands, abridged):

```rust
/// Evaluate an authorization request
Authorize(AuthorizeArgs),
/// Evaluate a Cedar expression
Evaluate(EvaluateArgs),
/// Validate a policy set against a schema
Validate(ValidateArgs),
/// Check that policies, expressions, schema, and/or entities successfully parse.
CheckParse(CheckParseArgs),
/// Link a template
Link(LinkArgs),
/// Format a policy set
Format(FormatArgs),
/// Translate Cedar policy syntax to JSON policy syntax (except comments)
TranslatePolicy(TranslatePolicyArgs),
/// Translate Cedar schema syntax to JSON schema syntax and vice versa (except comments)
TranslateSchema(TranslateSchemaArgs),
/// Visualize a set of JSON entities to the graphviz format.
Visualize(VisualizeArgs),
/// Create a Cedar project
New(NewArgs),
/// Partially evaluate an authorization request
PartiallyAuthorize(PartiallyAuthorizeArgs),
/// Partially evaluate an authorization request in a type-aware manner
Tpe(TpeArgs),
/// Run test cases on a policy set
RunTests(RunTestsArgs),
/// Symbolic analysis of Cedar policies using SymCC
Symcc(SymccArgs),
```

`run-tests` takes a JSON array of cases, each with a request, entities, the expected `decision`, the expected `reason` (determining policy ids) and `num_errors`. Errors render with source spans and suggestions ([type-system](type-system.md#capabilities-occurrence-typing-for-optional-attributes)); `--error-format` chooses human, plain (screen readers) or JSON.

`symcc` subcommands verify a single policy (never errors, always/never matches), pairs of policies (equivalent, implies, disjoint matches) and pairs of policy sets (always allows/denies, equivalent, implies, disjoint), restricted to a principal type, action and resource type, with optional counterexamples.

## 2. Cedar Analysis CLI (`cedar-lean-cli`)

The Lean-backed CLI (in `cedar-spec`) adds a findings-oriented layer over the same compiler.

**(real)** `cedar-spec/cedar-lean-cli/README.md`:

```
> cedar-lean-cli analyze --help
Run the Cedar Analyzer

Usage: cedar-lean-cli analyze <COMMAND>

Commands:
  policies  Analyze a PolicySet
  compare   Compare two PolicySets
```

`analyze policies` reports vacuous policies, redundant sets, a permit shadowed by another permit, a permit overridden by a forbid, and a forbid shadowed by a forbid, per request type. `analyze compare` classifies two policy sets per request type as equivalent, less permissive, more permissive or incomparable. `symcc … --print-smtlib` dumps the SMT problem instead of solving it.

**(real)** 2025 announcement, the refactoring example's output after a bad split:

```
Principal Type  Action UID  Resource Type  Status
User            view        Photo          Less Permissive
User            comment     Photo          Less Permissive
```

## 3. Formatter, language server, playground

- `cedar-policy-formatter`: pretty-prints with comments preserved; round-trip properties are fuzzed. 4.15.0 changed it to unquote attribute names that are identifiers.
- `cedar-language-server`: a crate in the main repository (contents not read).
- Playground at cedarpolicy.com (not used).
- Parse errors suggest fixes, e.g. 4.16.0: "Parse errors suggest `&&` and `||` for mistaken logical operators `and`, `or`, `&`, and `|`".

## 4. Testing support

| Tool | What it checks |
| --- | --- |
| `cedar run-tests` | Example-based decisions and reasons |
| Integration test corpus | Minimized DRT inputs (`cedar-integration-tests`) run in CI |
| `cedar-drt` | ~80 fuzz targets, DRT against Lean and PBT ([verification](verification.md#5-differential-random-testing-and-property-based-testing)) |
| Cedar Analysis | All-inputs checks with counterexamples |
| `cedar-benchmarking` | Regression thresholds on parse/validate/authorize timings |

## 5. Policy stores and migration

Policies live wherever the application stores them; AVP is the managed store ([runtime](runtime.md#6-amazon-verified-permissions-the-hosted-form)). Best-practice docs cover store design (populate scopes, per-resource actions, synthetic groups, no mutable identifiers, normalize inputs). Migration tooling seen: RFC 55's upgrade path kept old schema parsing behind a flag "so services that build on top of Cedar (e.g., Amazon Verified Permissions) [can] handle this upgrade for their customers invisibly"; AVP forced Cedar 2 stores to migrate in April 2026.

## 6. Evolution process

The RFC process has stages Pending → Unstable (experimental Cargo feature, no semver guarantee) → Stable, and stabilization requires that "corresponding changes have been made to the cedar-spec repo, both the formal model and the DRT infrastructure". Language versions are tracked separately from SDK versions, and "changes marked with a star (*) are _language breaking changes_" (changelog). Examples of language-breaking changes: removal of unspecified entities (RFC 55, 4.0), duplicate record keys made an error (RFC 20, 3.0), stricter validation (RFC 19, 3.0).

## 7. AI and agent workflow

None in the repositories read. The design properties that help an agent (policies as data, a validator with suggestions, counterexamples from analysis, a JSON test format) are general; AWS's IAM Policy Autopilot ships as an MCP server for IAM, not Cedar ([aws-iam](aws-iam.md#7-deriving-least-privilege-from-code-prior-work)).

## 8. Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| Analysis findings (shadowed, overridden, vacuous) as lints | Turns SMT into review comments | Solver in the lint loop |
| "Compare" as a deploy gate output (equivalent / more / less / incomparable per environment) | A plan shows the permission diff, not just the text diff | One query per environment |
| Language version separate from SDK version, breaking changes starred | Users see semantic changes | Discipline |
| Stabilization requires model and DRT updates | Spec and implementation never drift | Slower features |

## Sources

- `cedar/cedar-policy-cli/src/command.rs`, `command/symcc.rs`, `tests/sample.rs`; `cedar/cedar-policy/CHANGELOG.md`; `cedar/cedar-wasm/README.md`; crate listing of `cedar/`
- `cedar-spec/cedar-lean-cli/README.md`, `cedar-drt/README.md`, `cedar-benchmarking/README.md`
- `rfcs/README.md`, RFCs 0019, 0020, 0055
- `cedar-docs/docs/collections/_bestpractices/*` (headings and the scope/actions/meta-permissions pages in full)
- Cedar Analysis announcement: https://aws.amazon.com/blogs/opensource/introducing-cedar-analysis-open-source-tools-for-verifying-authorization-policies/
