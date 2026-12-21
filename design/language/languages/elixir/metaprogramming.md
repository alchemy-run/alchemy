# Elixir: metaprogramming

Back to [overview](overview.md).

Elixir is the mainstream language where most of the surface is macros. Code is represented as plain data (three-element tuples, lists, atoms, literals) called **quoted expressions**; a **macro** is a function that receives quoted arguments at compile time and returns a quoted result, expanded hygienically in the caller. A module body is ordinary code *executed at compile time*, so module attributes act as compile-time state, `use` injects code, and `@before_compile`/`@after_compile`/`@after_verify`/`@on_definition` hook the module's life cycle. On top of this, libraries ship DSLs that the compiler checks: Ecto queries, Phoenix verified routes, HEEx templates with change tracking derived at compile time, Nx numerical definitions. There is no type-level computation and no derived structural types in the type system; the compiler tracks compile-time vs runtime dependencies between modules to keep this cheap. At run time, modules expose `__info__/1`, docs and their AST chunk, and `Code` can parse and evaluate code.

## 1. Quoted expressions: the AST is data

Every call is `{name, metadata, args}`; a variable is `{name, metadata, context_atom}`. Atoms, numbers, lists, strings and two-tuples quote to themselves. **(real, "Quote and unquote" guide)**

```elixir
iex> quote do: sum(1, 2, 3)
{:sum, [], [1, 2, 3]}
iex> quote do: 1 + 2
{:+, [context: Elixir, imports: [{1, Kernel}, {2, Kernel}]], [1, 2]}
iex> quote do: %{1 => 2}
{:%{}, [], [{1, 2}]}
iex> quote do: x
{:x, [], Elixir}
```

The general shape, from the same guide: `{atom | tuple, list, list | atom}`. The syntax was designed so every construct, including `def`, `defmodule`, `if` and `do`/`end` blocks, is a call in this form (keyword lists: `if c, do: a, else: b` is `if(c, [do: a, else: b])`). The design-principles paper calls the syntax "similar to M-expressions introduced by McCarthy for LISP" and uses it as a constraint on type syntax: "all the operators and notation found in types must match their uses outside of types".

## 2. `unquote`, `unquote_splicing`, `Macro.escape`

`unquote` injects a quoted value into a `quote`; `unquote_splicing` injects a list's elements. **(real, same guide)**

```elixir
iex> number = 13
iex> Macro.to_string(quote do: 11 + unquote(number))
"11 + 13"
iex> fun = :hello
iex> Macro.to_string(quote do: unquote(fun)(:world))
"hello(:world)"
iex> inner = [3, 4, 5]
iex> Macro.to_string(quote do: [1, 2, unquote_splicing(inner), 6])
"[1, 2, 3, 4, 5, 6]"
```

A runtime *value* is not always valid AST; `Macro.escape/1` converts it, and some values cannot be converted. **(real)**

```elixir
iex> map = %{hello: :world}
iex> Macro.escape(map)
{:%{}, [], [hello: :world]}
```

> values like functions and references cannot be converted to a quoted expression at all.

That one sentence matters for staging: a closure built at compile time cannot be spliced into code (except an external `&Mod.fun/arity`, which escapes as a call). Compile-time values cross into runtime code only as data.

## 3. Macros and hygiene

A macro receives its arguments unevaluated. **(real, "Macros" guide)**

```elixir
defmodule Unless do
  def fun_unless(clause, do: expression), do: if(!clause, do: expression)

  defmacro macro_unless(clause, do: expression) do
    quote do
      if(!unquote(clause), do: unquote(expression))
    end
  end
end

iex> Unless.macro_unless(true, do: IO.puts("this should never be printed"))
nil
iex> Unless.fun_unless(true, do: IO.puts("this should never be printed"))
this should never be printed
nil
```

`if` itself is a macro over `case` in `Kernel`. What cannot be overridden is the list of **special forms** in `Kernel.SpecialForms` (`quote`, `unquote`, `case`, `fn`, `receive`, `try`, `import`, `alias`, `require`, `%{}`, `{}`, `<<>>`, `__CALLER__`, `__ENV__`, …).

**Hygiene** works by tagging each variable with its context (the third tuple element): a variable written inside a quote in module `Sample` is `{:x, [line: 3], Sample}`, distinct from the caller's `{:x, [line: 3], nil}`. `var!/1` deliberately breaks hygiene. **(real, same guide)**

```elixir
defmodule Hygiene do
  defmacro no_interference, do: quote(do: a = 1)
  defmacro interference,    do: quote(do: var!(a) = 1)
end

defmodule HygieneTest do
  def go do
    require Hygiene
    a = 13
    Hygiene.no_interference()
    a                      # => 13
  end
end
```

Imports and aliases are hygienic too (the macro resolves names as in its own module; `alias!/1` opts out). The guide lists the guarantees: macros are **hygienic**, **lexical** ("impossible to inject code or macros globally … you need to explicitly `require` or `import`"), and **explicit** ("a macro must be explicitly invoked in the caller"; no parse transforms). `Macro.var/2` builds a variable in a chosen context, `Macro.unique_var/2` a fresh one.

### `__CALLER__` and `__ENV__`

Inside a macro, `__CALLER__` is the caller's `Macro.Env`: module, function, file, line, aliases, imports, requires, and the variables in scope. Libraries use it to resolve aliases the way the caller would (`Macro.expand/2`) and to report errors at the caller's line.

### Inspecting expansion

```elixir
iex> expr = quote do: Unless.macro_unless(true, do: IO.puts("this should never be printed"))
iex> res  = Macro.expand_once(expr, __ENV__)
iex> IO.puts(Macro.to_string(res))
if !true do
  IO.puts("this should never be printed")
end
```

**(real, "Macros" guide)**

## 4. Compile-time execution: the module body runs

A `defmodule` body is evaluated at compile time, top to bottom; `def` registers a function, `@attr value` stores a value. Reading an attribute inside a function **snapshots** its value into the compiled code. **(real, "Module attributes" guide)**

```elixir
defmodule MyApp.Status do
  @service URI.parse("https://example.com")       # runs at compile time
  def status(email) do
    SomeHttpClient.get(@service)
  end
end
# effectively compiles to: SomeHttpClient.get(%URI{authority: "example.com", host: "example.com", port: 443, scheme: "https"})
```

So the language has a compile-time evaluator over the whole language (with I/O), much like Zig's `comptime` but without types as values. Two caveats from the docs: "you cannot invoke functions defined in the same module as part of the attribute itself, as those functions have not yet been defined", and each read is a separate snapshot ("you end-up increasing compilation times"). v1.20 added `module_definition: :interpreted` to *interpret* module bodies instead of compiling them first, for faster builds on many cores. 1.21 stopped folding `URI.parse/1` at compile time because its result "depend[s] on the default ports configured at runtime": the boundary between phases is a recurring source of bugs.

### Attributes as accumulated state

`Module.register_attribute(__MODULE__, :tests, accumulate: true)` turns an attribute into a list that macros append to; `@before_compile` reads it when the module is complete. The "Domain-specific languages" guide builds a test framework this way. **(real, abridged)**

```elixir
defmodule TestCase do
  defmacro __using__(_opts) do
    quote do
      import TestCase
      @tests []
      @before_compile TestCase
    end
  end

  defmacro test(description, do: block) do
    function_name = String.to_unsafe_atom("test " <> description)
    quote do
      @tests [unquote(function_name) | @tests]
      def unquote(function_name)(), do: unquote(block)
    end
  end

  defmacro __before_compile__(_env) do
    quote do
      def run do
        Enum.each(@tests, fn name ->
          IO.puts("Running #{name}")
          apply(__MODULE__, name, [])
        end)
      end
    end
  end
end
```

The guide's own verdict comes first: "`data > functions > macros`"; macros are "hard and expensive to test" and limit composition ("it is impossible to [validate conditionally] with the macros approach unless its DSL is augmented").

## 5. `use` and module life-cycle hooks

`use Mod, opts` is `require Mod; Mod.__using__(opts)`: the callee returns code to inject into the caller. It is how `use GenServer`, `use Phoenix.Component`, `use ExUnit.Case` work. The anti-patterns guide warns against `use` where `import` suffices, because injected code is invisible.

| Hook (module attribute) | Runs | Receives | Typical use |
| --- | --- | --- | --- |
| `@before_compile Mod` | When the body is done, before bytecode | `env`; a macro's result is injected at the end | Generate functions from accumulated attributes |
| `@on_definition Mod` | Each `def`/`defp`/`defmacro` clause | env, kind, name, args, guards, body (quoted) | Annotate/record functions; "only invoke functions and never macros" so it cannot redefine |
| `@after_compile Mod` | After bytecode exists, possibly before load | env, bytecode | Inspect generated code |
| `@after_verify Mod` (1.14+) | After cross-module verification, re-run when *runtime* deps change | the module name | Check references without compile-time deps (Phoenix routes, LiveView components) |
| `@on_load :fun` | Every time the module is loaded at run time | — | Load NIFs |

**(real, `Module` moduledoc, condensed)** The `@on_definition` example from those docs:

```elixir
defmodule Hooks do
  def on_def(_env, kind, name, args, guards, body) do
    IO.puts("Defining #{kind} named #{name} with args:")
    IO.inspect(args)
    IO.puts("and guards")
    IO.inspect(guards)
    IO.puts("and body")
    IO.puts(Macro.to_string(body))
  end
end

defmodule MyModule do
  @on_definition {Hooks, :on_def}
  def hello(arg) when is_binary(arg) or is_list(arg), do: "Hello" <> to_string(arg)
  def hello(_), do: :ok
end
```

`@on_definition` hands over every function body as AST at compile time. This is the closest Elixir has to "code reflection": a library can record function bodies, but only of modules that opt in.

## 6. Protocols and derivation

Protocols (see [type-system](type-system.md#5-polymorphism-protocols-and-behaviours)) dispatch on the runtime type. **Consolidation** at build time rewrites each protocol module into a single function over the known implementations. `@derive` asks a protocol to generate an implementation for a struct, e.g. `@derive {Jason.Encoder, only: [:name]}` or `@derive {Inspect, except: [:password]}`. 1.22 moves the hook into the protocol: "Defining `__deriving__/3` in the `Any` implementation of a protocol is deprecated in favor of defining the `__deriving__/2` macro in the protocol itself" (`CHANGELOG.md`, `main`).

Derivation is therefore macro code that reads the struct's field list (`Module`/`__info__(:struct)`) at compile time. There is no generic representation of a type (no `Generic`, no `Mirror`), so each deriver reimplements field traversal.

## 7. Sigils: hooks for embedded syntax

`~x"..."mods` calls `sigil_x(string_or_ast, modifiers)`, a function or a macro; as a macro it sees the string (and interpolations) at compile time. **(real, "Sigils" guide)**

```elixir
defmodule MySigils do
  def sigil_i(string, []), do: String.to_integer(string)
  def sigil_i(string, [?n]), do: -String.to_integer(string)
end

iex> import MySigils
iex> ~i(13)
13
iex> ~i(42)n
-42
```

Multi-letter uppercase sigils (`~HTML`, `~SQL`) are allowed. Phoenix's `~p` (routes), LiveView's `~H` (HEEx) and Regex's `~r` (compiled at compile time) are sigil macros: the string is parsed by the library and turned into code.

## 8. DSL: Ecto queries

Ecto's `from` and the pipe macros (`where/3`, `select/3`, …) receive their expressions quoted and **escape** them into an `%Ecto.Query{}` data structure; external values must be marked with `^` (pinning). **(real, `Ecto.Query` moduledoc, Ecto 3.15)**

```elixir
def with_minimum(age, height_ft) do
  from u in "users",
    where: u.age > ^age and u.height > ^(height_ft * 3.28),
    select: u.name
end

from p in Post, join: c in Comment, on: c.post_id == p.id
from [p, ..., c] in posts_with_comments, select: {p.title, c.body}
from c in Comment, where: as(:posts).id == c.post_id      # late (named) binding
```

What is checked when:

| Check | When | How |
| --- | --- | --- |
| Expression vocabulary (operators, `fragment`, aggregates, `type/2`, `is_nil`) | Compile time | `Ecto.Query.Builder.escape/5` pattern-matches the AST and raises `Ecto.Query.CompileError`: "`#{Macro.to_string(expr)}` is not a valid query expression" |
| Bindings (`variable \`x\` is bound twice`, unknown variable) | Compile time | Builder |
| Interpolated values | Run time | Cast against schema field types when the query is planned; `Ecto.Query.CastError` |
| Field existence | Run time, at planning | `Ecto.Query.Planner`: "field `#{field}` in `#{kind}` does not exist in schema #{inspect(schema)}", with a Jaro-distance "did you mean" hint |
| `nil` comparison | Run time | Raises; must use `is_nil/1` ("security measure") |
| SQL generation | Run time, cached | The adapter compiles the normalized query; the planner keys an ETS cache on the query's shape (`query_with_cache`) |

The builder does "all calculations at compile time" when it can (`builder/from.ex` and friends), so a static query is mostly a literal struct in the bytecode. Composition works because bindings are positional (or named with `as:`) and queries are values (`from u in query, select: u.name`). Fields are not checked at compile time even with a schema, because the schema is another module and checking it would make every query a compile-time dependency on its schema.

Compared to LINQ expression trees ([csharp](../csharp/metaprogramming.md)): Ecto has no typed lambda; the "tree" is a library-specific data structure built by a macro, not a general expression type, and the column types never reach the host type system.

## 9. DSL: Phoenix verified routes

`~p"/posts/#{post}"` is a sigil macro that records the literal path at compile time and checks it against the router *after verification*, so the router is a runtime dependency, not a compile-time one. **(real, `Phoenix.VerifiedRoutes` moduledoc and source)**

```elixir
~H"""
<a href={~p"/sessions/new"}>Log in</a>
"""
redirect(to: url(~p"/posts/#{post}"))
```

```console
warning: no route path for AppWeb.Router matches "/postz/#{post}"
  lib/app_web/controllers/post_controller.ex:100: AppWeb.PostController.show/2
```

```elixir
defmacro __before_compile__(_env) do
  quote do
    @after_verify {__MODULE__, :__phoenix_verify_routes__}
    def __phoenix_verify_routes__(_module) do
      unquote(__MODULE__).__verify__(@phoenix_verified_routes)
    end
  end
end

def __verify__(routes) when is_list(routes) do
  Enum.each(routes, fn %__MODULE__{} = route ->
    test_path = split_test_path(route.test_path)
    unless route.router.verified_route?([], test_path) do
      IO.warn("no route path for #{inspect(route.router)} matches #{route.inspected_route}", ...)
    end
  end)
end
```

Limits stated in the docs: "you must have a static segment between dynamic interpolations in order for a route to be verified"; `~p"/media/#{type}/#{post}"` is not checked. Interpolated values go through the `Phoenix.Param` protocol. The result is a warning, not an error, and the check is literal-path matching, not a typed router.

## 10. DSL: HEEx and LiveView

### Compile-time checked components

Function components declare attributes with `attr/3`; the `:phoenix_live_view` compiler warns at the *caller*. **(real, `Phoenix.Component` moduledoc, LiveView 1.3.0-dev)**

```elixir
attr :name, :string, required: true
def greet(assigns) do
  ~H"""
  <p>Hello, {@name}!</p>
  """
end
```

```heex
<MyComponent.greet />
<!-- warning: missing required attribute "name" for component MyAppWeb.MyComponent.greet/1
         lib/app_web/my_component.ex:15 -->
```

The checks are: missing required attribute, unknown attribute, a *literal* attribute whose type mismatches (`:string`, `:atom`, `:boolean`, `:integer`, `:float`, `:map`, `:list`), a literal not in `:values`. "LiveView does not perform any validation at runtime. This means the type information is mostly used for documentation and reflection purposes." The component-call checks also run in `@after_verify` (`phoenix_component/declarative.ex`). The `~H` engine also validates HTML structure (unclosed tags) at compile time.

### Change tracking derived at compile time

The template compiler splits each template into static strings and dynamic expressions, and records which assigns each dynamic expression reads. At run time, `:dynamic` is a function that returns `nil` for parts whose assigns did not change. **(real, `Phoenix.LiveView.Engine` moduledoc)**

```elixir
%Phoenix.LiveView.Rendered{
  static: ["foo", "bar", "baz"],
  dynamic: fn track_changes? -> ["left", "right"] end
}
```

```heex
<div id={"user_#{@user.id}"}>
  {@user.name}
</div>
```

> If the `@user.name` changes but `@user.id` doesn't, then LiveView will re-render only `@user.name` and it will not execute or resend `@user.id` at all.

Comprehensions send their statics once and per-entry dynamics; nested templates carry a fingerprint. The limitation is the price of a syntactic analysis: "LiveView has to disable change tracking whenever variables are used in the template", and data loaded inside a template is never re-run ("Phoenix will never re-render the section above") (`assigns-eex.md`). This is a compile-time dependency analysis that a reactive-signals runtime would do dynamically.

## 11. DSL: Nx `defn` (a different language inside Elixir)

`defn` reinterprets a subset of Elixir as a tensor program: `Kernel` is replaced by `Nx.Defn.Kernel`, the body is traced into an expression graph, and a compiler backend (EXLA/XLA, Torchx, the evaluator) JIT-compiles it per input shape and type. **(real, `Nx.Defn` moduledoc, Nx 1.1.0)**

```elixir
defmodule MyModule do
  import Nx.Defn
  defn softmax(t) do
    Nx.exp(t) / Nx.sum(Nx.exp(t))
  end
end

fun = Nx.Defn.jit(&MyModule.softmax/1, compiler: EXLA)
```

> `defn` functions are compiled when they are invoked, based on the type and shapes of the tensors given as arguments … The compilation is then cached based on the tensors shapes and types.

Semantics change inside `defn`: `and`/`or` work on 0/1 numbers; arbitrary Elixir runs only in `deftransform` functions at trace time. This is staging by tracing (like JAX), built from macros; the typed-dataframe goal in design.md relates to Explorer, which sits on Nx and Polars (not read for this page).

## 12. Compile-time tracers and dependency tracking

The compiler emits **tracer events** for every alias, import, require, remote/local call, struct expansion, `compile_env` read, and module definition; tools register a module with `trace/2`. **(real, `Code` moduledoc)**

```elixir
defmodule MyTracer do
  def trace({:remote_function, _meta, module, name, arity}, env) do
    IO.puts("#{env.file}:#{env.line} #{inspect(module)}.#{name}/#{arity}")
    :ok
  end
  def trace(_event, _env), do: :ok
end
```

Mix uses the same information to classify edges between files as **compile**, **export**, or **runtime** dependencies. **(real, `mix xref` docs)**

```elixir
defmodule A do
  @hello B.hello()          # compile-time dependency on B (and transitively on C)
  def hello, do: @hello
end
defmodule B do
  def hello, do: "hello"
  def world, do: C.world()  # runtime dependency on C
end
```

> If `C.world/0` changes, `B` is marked as stale. `B` does not need to be recompiled … but anything that depends on `B` at compile-time has to recompile, and that includes `A`.

Export dependencies cover structs and public definitions: importing a module or using its struct recompiles only when its API changes. 1.21 adds `mix xref explain FILE` to show why a file is recompiled. The macro anti-pattern guide shows the fix for a DSL that accidentally makes its arguments compile-time deps: expand them "as if it was inside the `call/2` function" with `Macro.expand_literals/2`. Every macro-heavy DSL in this page is shaped by this graph; Phoenix's `@after_verify` design exists to keep routes out of it.

## 13. Runtime reflection

Compiled modules carry their metadata. `__info__/1` returns `:attributes`, `:compile`, `:functions`, `:macros`, `:md5`, `:module`, `:struct` (`Module` docs). `Code.fetch_docs/1` reads the docs chunk; `Code.Typespec.fetch_specs/1` the specs. Debug info (on by default in dev builds) stores the module's Erlang abstract code, from which tools rebuild ASTs; Elixir also writes its own `"ExCk"` BEAM chunk (read in `module/parallel_checker.ex`) with export and checker information used across modules and dependencies.

```elixir
iex> String.__info__(:functions) |> Enum.take(3)
iex> Code.fetch_docs(Enum)
iex> {:ok, quoted} = Code.string_to_quoted("1 + 2")
iex> Code.eval_quoted(quoted)
{3, []}
```

**(sketch; APIs real, outputs elided)**

Values carry their type at run time (every term is tagged), so `is_map/1`, `is_struct(x, User)`, `x.__struct__` and `:erlang.fun_info/1` are runtime type reflection. **There is no runtime reflection of a function's body**: a closure is code index + environment (see [runtime](runtime.md#5-distribution-and-what-a-serialized-closure-is)); its AST is not attached. Recovering it requires the module's debug info and the compiler-generated lambda name.

**Tracing** is the BEAM's live reflection: `:dbg`, `:trace` sessions (OTP 27 multiple sessions), `:recon_trace`, and `Process.info/2` inspect a running system without recompiling. **Evaluation**: `Code.eval_string/3`, `Code.eval_quoted/3`, `Code.compile_quoted/2` (defines modules at run time). Livebook and IEx are built on these.

## 14. Limits and costs

| Limit | Where it bites |
| --- | --- |
| Macros see syntax, not types | Ecto cannot check a field's type at compile time; LiveView checks only literal attributes |
| Order-dependent module bodies | `@before_compile` must live in another module; attributes read before being set warn |
| Every macro use is a compile-time dependency | Large recompilation graphs; the reason for `@after_verify`, `Macro.expand_literals` |
| Funs and refs cannot be escaped | Compile-time closures cannot be spliced into runtime code |
| No type-directed derivation | Each `@derive` handler walks struct fields by hand; no generic product/sum view |
| Atoms from DSL strings | `String.to_atom` on generated names leaks the atom table (1.21 renames it `to_unsafe_atom`) |
| Errors at macro boundaries | Stack traces point into generated code unless the library rewrites them (Ecto's `error!` drops its own frames) |

## 15. Scorecard against the six goals

| Goal | Elixir | Why |
| --- | --- | --- |
| Dependent types | **None** | No value-indexed types; guards are runtime checks the type system reads as narrowing |
| Mapped types | **None** (macro emulation only) | No type-level functions; macros can generate code from a struct's fields, but the result has no type relation to the input |
| Runtime type reflection | **Strong (dynamic)** | Every term is tagged; `is_*` guards, `__struct__`, `__info__`, `fun_info`; but no first-class reified *static* types at run time (types are erased) |
| Runtime code reflection | **Partial** | Module AST/abstract code via debug info, `@on_definition` capture, `Code.string_to_quoted`/`eval_quoted`; closures are opaque at run time |
| Literal types | **Partial** | Singleton atom types with cofinite sets and negation (precise); no string, integer or float literal types |
| Derived structural types | **None in types / Partial in code** | Map types like `%{..., key: not_set()}` are *computed* by the checker for `Map.delete` etc. (internally a derived type), but users cannot name or derive types; `@derive` derives code |

## What to take / what to leave (options)

| Option | Cost |
| --- | --- |
| Code as uniform data (`{name, meta, args}`) with explicit `quote`/`unquote` | Uniform AST loses type information; a typed language would need typed quotes (Scala 3, Lean `Expr`) |
| Hygiene by context-tagged variables, with explicit opt-outs (`var!`, `alias!`) | Cheap and understandable; does not cover hygiene of *types* |
| Macros must be required/imported explicitly (lexical, no global rewrites) | Less magic, more `use` boilerplate |
| Life-cycle hooks, especially a "verify" phase after all modules compile | Needs a dependency classification (compile/export/runtime) in the build tool |
| DSLs that escape expressions into data (Ecto) | Errors split between compile time (syntax) and run time (schema) |
| Compile-time dependency analysis of templates (LiveView change tracking) | Breaks on indirection (locals); a typed effect/signal analysis could be exact |
| Staging by tracing (Nx `defn`) | Semantic differences inside the staged region |
| Leave: compile-time state via mutable module attributes | Order-sensitive, hard to analyse, invisible to types |

## Questions it raises

- Should DSL checks that need another module's definition (routes, schemas) run in a verify phase so the dependency stays "runtime" for incremental builds?
- Can change tracking (LiveView) be derived from types and effects rather than from syntax?
- If closures carried their quoted body, could `@on_definition`-style capture become a runtime feature for IAM inference over shipped closures?
- Is a uniform untyped AST plus a separate type checker (Elixir) better or worse for an AI agent than typed quotations?

## Sources

- Elixir guides (`main`), read in full: `meta-programming/quote-and-unquote.md`, `macros.md`, `domain-specific-languages.md`; `getting-started/module-attributes.md`, `sigils.md`, `protocols.md`; `anti-patterns/macro-anti-patterns.md`.
- `lib/elixir/lib/module.ex` moduledoc (attributes, compile callbacks, `@on_definition`, `__info__`), `lib/elixir/lib/code.ex` (compilation tracers), `lib/mix/lib/mix/tasks/xref.ex` (dependency types, `xref explain`): read the relevant sections.
- Elixir `CHANGELOG.md` 1.20–1.22: `module_definition: :interpreted`, URI folding fix, `__deriving__/2`, `to_unsafe_atom`.
- Ecto `main` (3.15.0): `lib/ecto/query.ex` moduledoc, `lib/ecto/query/builder.ex` (escape, `error!`), `builder/from.ex`, `query/planner.ex` (field checks, cache): https://github.com/elixir-ecto/ecto
- Phoenix `main` (1.9.0-dev): `lib/phoenix/verified_routes.ex`: https://github.com/phoenixframework/phoenix
- Phoenix LiveView `main` (1.3.0-dev): `lib/phoenix_component.ex` (attrs, compile-time validations), `lib/phoenix_component/declarative.ex` (`@after_verify`), `lib/phoenix_live_view/engine.ex` moduledoc, `guides/server/assigns-eex.md`: https://github.com/phoenixframework/phoenix_live_view
- Nx `main` (1.1.0): `nx/lib/nx/defn.ex` moduledoc: https://github.com/elixir-nx/nx
- Castagna, Duboc, Valim (2024), §5 "Type Syntax": M-expression remark and syntax constraint.
- Not read: Explorer, Ash, Spark (DSL frameworks), the format of Elixir's `"ExCk"` chunk (named from `parallel_checker.ex` only).
