# Elixir: syntax

Describes Elixir **v1.20.5** (stable) with the changes in **v1.21.0-rc.0** and `main` (1.22.0-dev) marked, running on Erlang/OTP 27–29, as of 2026-12-20.
Checked against the official [Syntax reference](https://hexdocs.pm/elixir/syntax-reference.html), [Operators reference](https://hexdocs.pm/elixir/operators.html), [Patterns and guards](https://hexdocs.pm/elixir/patterns-and-guards.html), [Typespecs](https://hexdocs.pm/elixir/typespecs.html), [Gradual set-theoretic types](https://hexdocs.pm/elixir/gradual-set-theoretic-types.html) and the yecc grammar [`elixir_parser.yrl`](https://github.com/elixir-lang/elixir/blob/main/lib/elixir/src/elixir_parser.yrl); the Erlang part against the [Erlang reference manual](https://www.erlang.org/doc/system/reference_manual.html) for OTP 29.

Back to [overview](overview.md). Blocks are labelled **(real)** when copied from the reference or guides (source named) and **(sketch)** when composed from documented forms. The key fact for reading this page: almost all of Elixir is **one call syntax plus four optional-syntax rules**; `def`, `if`, `defmodule` and `|>` are macros, not grammar. §14 shows the data every construct parses to.

## 1. Lexical structure

### Comments

```elixir
# A line comment. There are no block comments.

@moduledoc """
Module documentation: Markdown in a heredoc, stored in the .beam docs chunk.
"""

@doc "Function documentation, shown by `h` in IEx and by ExDoc."
@doc since: "1.2.0", deprecated: "Use bar/1 instead"
@doc false                       # hide from docs
@typedoc "Documents the @type that follows."
```

Documentation is not a comment form: it is a module attribute (§13) whose value is a string, kept at run time (`Code.fetch_docs/1`).

### Identifiers and naming

```elixir
snake_case_var   _ignored   _          # variables and function names: start lowercase or _
valid? save!                           # may end in ? (predicate) or ! (raises on failure)
MyApp.UserController                   # aliases: start ASCII uppercase; expand to :"Elixir.MyApp.UserController"
:atom  :ok  :"with spaces"  :foo@bar   # atoms
http_сервер                            # Unicode identifiers (UAX #31); mixed scripts only across "_" (1.18)
```

Variables and calls may use Unicode letters (UAX #31, UTS #39 confusable and mixed-script checks); aliases are ASCII only. Names beginning with `_` mark intentionally unused bindings; reading one warns. Conventions: `snake_case` for functions, variables, atoms and files; `CamelCase` for aliases; `is_` prefix for guards, `?` suffix for non-guard predicates (naming-conventions reference).

### Whitespace, layout and optional syntax

Not indentation-sensitive. Expressions are separated by newlines or `;`. The four optional-syntax rules **(real, "Optional syntax sheet")**:

```elixir
if variable? do Call.this() else Call.that() end
if variable?, do: Call.this(), else: Call.that()                 # 1. do-end block = keyword list
if variable?, [do: Call.this(), else: Call.that()]               # 2. a trailing keyword list needs no brackets
if variable?, [{:do, Call.this()}, {:else, Call.that()}]         # 3. a keyword list is a list of 2-tuples
if(variable?, [{:do, Call.this()}, {:else, Call.that()}])        # 4. call parentheses are optional
```

Further layout rules from the syntax reference:

```elixir
add(1, 2)        # parens must touch the name: `add (1, 2)` is a syntax error
foo()            # zero-arity local calls need parens (bare `foo` is a variable; undefined = compile error)
map.field        # remote call without parens = map field access
mod.fun()        # with parens = function call
[1, 2, 3,]       # trailing commas allowed in containers
```

### Reserved words

The complete list **(real, syntax reference)**:

```text
true false nil            # atoms
when and or not in        # operators
fn                        # anonymous functions
do end catch rescue after else   # do-end blocks
```

Everything else that looks like a keyword is a **macro** or **special form** that can be shadowed by name only through imports. Special forms (`Kernel.SpecialForms`, cannot be overridden):

```text
%{} {} <<>> % ^ . = & :: __aliases__ __block__
alias case cond for fn import quote receive require super try unquote unquote_splicing with
__CALLER__ __DIR__ __ENV__ __MODULE__ __STACKTRACE__
```

Common `Kernel` macros that read like keywords:

```text
def defp defmacro defmacrop defguard defguardp defdelegate defmodule defprotocol defimpl
defstruct defexception defoverridable if unless use raise reraise @ |> .. var! alias! binding
dbg then tap match? destructure get_in put_in update_in pop_in get_and_update_in sigil_*
```

## 2. Literals

```elixir
# integers: arbitrary precision; _ separators; no suffixes
1_000_000   0x1F   0o17   0b1010   -42
?a          # 97: the code point of a character
?\n  ?\s    # escaped characters

# floats: IEEE 754 double; a digit is required on both sides of the dot
1.0   0.5   123.4e10   1.0E-3        # `1e10` and `.5` are not floats

# booleans and nil (atoms :true, :false, :nil)
true   false   nil                   # only false and nil are falsy

# atoms
:ok   :"quoted atom"   :+   String   # an alias is an atom: String == :"Elixir.String"
:"foo_#{x}"                          # interpolated atom: soft-deprecated in 1.21 (use String.to_unsafe_atom/1)
```

### Strings, charlists, interpolation

```elixir
"héllo"                       # UTF-8 binary
"tab\there \u{1F600} \x41"    # escapes: \\ \a \b \d \e \f \n \r \s \t \v \0 \xDD \uDDDD \u{D...}
"1 + 1 = #{1 + 1}"            # interpolation calls String.Chars.to_string/1
"a" <> "b"                    # binary concatenation

"""
Heredoc: the closing quotes' indentation is stripped from every line.
Ends with a newline.
"""

~c"abc"                       # charlist [97, 98, 99] (Erlang's string)
'abc'                         # same; deprecated since 1.17 (warning), use ~c
<<104, 105>>                  # "hi": a binary literal (see bitstrings below)
```

### Sigils

`~` + one lowercase letter (interpolates and escapes) or one or more uppercase letters/digits (raw), a delimiter pair, then letter/digit modifiers. Delimiters: `( ) [ ] { } < > " " ' ' | | / /`, plus heredocs `"""` and `'''`. **(real, "Sigils" guide and syntax reference)**

```elixir
~s(a "quoted" #{x})      ~S(no #{escape} \n)      # strings
~c(charlist)             ~C(raw charlist)
~w(foo bar bat)          ~w(foo bar bat)a         # word list; modifiers a (atoms), c, s
~r/foo|bar/i             ~r(^https?://)           # Regex (PCRE); modifiers such as i m s u x
~D[2019-10-31]   ~T[23:00:07.0]   ~N[2019-10-31 23:00:07]   ~U[2019-10-31 19:59:03Z]
~S"""
raw heredoc, common for @doc with backslashes
"""

~i(42)n                  # custom: calls sigil_i("42", [?n]) — a function or macro in scope
~HTML"<p/>"              # multi-letter uppercase sigils allowed since 1.15 (e.g. LiveView's ~H, Phoenix ~p)
```

`~R` (uppercase regex) is deprecated since 1.16; escaping the closing delimiter in uppercase sigils since 1.17.

### Collections

```elixir
[1, 2, 3]            [1 | [2, 3]]         [1 | 2]        # list, cons, improper list
{:ok, "x"}           {}                                  # tuple (contiguous, fixed size)
[a: 1, b: 2]         [{:a, 1}, {:b, 2}]                  # keyword list (same value)
%{"k" => 1, 2 => :v}                                     # map, any keys
%{name: "Ana", age: 7}                                   # atom keys shorthand
%{"k" => 1, name: "Ana"}                                 # mixing: keyword pairs must come last
%User{name: "Ana"}                                       # struct (a map with :__struct__)
MapSet.new([1, 2])                                       # sets: no literal, a library struct
```

### Ranges, regex, dates, binaries

```elixir
1..10          1..10//2        10..1//-1        # ranges with step (//step since 1.12)
..                                             # full slice, as in String.slice(s, ..) (since 1.14)
x in 1..10                                     # membership, also in guards
<<1, 2, 3>>   <<"abc", 0>>   <<1::size(4), 15::4>>   # binaries and bitstrings (§17.1)
```

No literals exist for pids, references, ports or functions; they print as `#PID<0.108.0>`, `#Reference<...>`, `#Port<...>`, `#Function<...>`. Durations are values of `Duration` (since 1.17), built with `Duration.new!/1` or `to_timeout/1`, not literals.

## 3. Bindings and declarations

```elixir
x = 1                 # bind (a match against a variable pattern)
x = x + 1             # rebinding: a new binding shadows; data is never mutated
^x = 2                # pin: match against the current value of x
{a, b} = {1, 2}       # destructuring is matching
[h | t] = [1, 2, 3]
%{name: name} = user
_ = expensive()       # discard

@timeout 5_000        # module attribute: a compile-time constant inside a module (§13)
```

There is no `let`, `var`, `const` or `mut`. Scope is lexical per function clause and per block; variables bound inside `if`/`case`/`cond`/`receive` branches do not leak out. Closures capture the value at creation.

```elixir
x = 1
if true, do: x = 2    # warning: unused; the outer x is still 1
x = if true, do: 2, else: x   # the idiom: bind the result
```

## 4. Functions

```elixir
defmodule Math do
  def add(a, b), do: a + b                    # public, keyword form
  def add(a, b, c) do                         # different arity = different function (add/3)
    a + b + c
  end

  defp helper(x), do: x * 2                   # private

  def greet(name, greeting \\ "Hello")        # default argument via \\
  def greet(name, greeting), do: "#{greeting}, #{name}"   # a body-less head declares defaults for all clauses

  def zero?(0), do: true                      # multiple clauses, tried in order
  def zero?(x) when is_integer(x), do: false  # guard
end
```

Named arguments do not exist; the idiom is a trailing keyword list `opts \\ []` read with `Keyword.get/3`. Variadic functions do not exist (arity is part of the name: `add/2`). The last expression is the return value; there is no `return`.

### Anonymous functions, captures, calls

```elixir
add = fn a, b -> a + b end
add.(1, 2)                         # anonymous functions are called with .()
fizz = fn
  0, 0, _ -> "FizzBuzz"            # multiple clauses, patterns and guards
  0, _, _ -> "Fizz"
  _, 0, _ -> "Buzz"
  _, _, x -> x
end

&String.length/1                   # capture a named function
&Math.add(&1, 10)                  # partial application via placeholders &1, &2...
&(&1 * &2)                         # short anonymous function
&{&1, &2}   &[&1 | &2]             # capture building a tuple/list
Enum.map(list, &(&1 * 2))
```

### Pipelines and helpers

```elixir
"  Hi  " |> String.trim() |> String.upcase()   # x |> f(a) is f(x, a)
value |> then(&Map.put(%{}, :k, &1))           # pipe into a non-first position (1.12)
value |> tap(&IO.inspect/1)                    # side effect, return input (1.12)
value |> dbg()                                 # prints each pipeline step (1.14)
```

### Operators as functions and recursion

```elixir
Kernel.+(1, 2)        &+/2        Enum.reduce(list, 0, &+/2)
def a ~> b, do: max(a, b)          # define an operator (only parseable ones, §9)

def sum([]), do: 0                 # recursion is the loop; tail calls are proper
def sum([h | t]), do: h + sum(t)
def sum2(list, acc \\ 0)
def sum2([], acc), do: acc
def sum2([h | t], acc), do: sum2(t, acc + h)   # tail-recursive
```

## 5. Types

Elixir values are dynamically typed. Three notations describe types:

1. **Runtime type tests** (`is_integer/1`, patterns, guards), which the compiler reads.
2. **Typespecs** (`@type`, `@spec`, from Erlang): documentation and Dialyzer input; the compiler does not check them; "may be phased out".
3. **Set-theoretic types**: what the compiler infers and prints in warnings since 1.17. **There is no syntax to write them in code in any release**; the reference and cheatsheet document the notation, and user signatures are milestone 3 of the roadmap with no date.

### 5.1 Runtime type tests

```elixir
is_atom/1 is_binary/1 is_bitstring/1 is_boolean/1 is_float/1 is_function/1 is_function/2
is_integer/1 is_list/1 is_map/1 is_map_key/2 is_nil/1 is_number/1 is_pid/1 is_port/1
is_reference/1 is_tuple/1 is_struct/1 is_struct/2 is_exception/1 is_non_struct_map/1 (1.17)
```

### 5.2 Typespecs

**(real, typespecs reference)**

```elixir
@type word() :: String.t()                      # public alias
@typep internal :: {atom(), integer()}          # private
@opaque t :: %__MODULE__{items: list()}         # public name, hidden structure
@type dict(key, value) :: [{key, value}]        # parameterized

@spec long_word?(word()) :: boolean()
@spec function(arg) :: [arg] when arg: atom     # bounded type variable
@spec function(arg) :: [arg] when arg: var      # unbounded
@spec days_since_epoch(year :: integer, month :: integer, day :: integer) :: integer
@spec parse(integer) :: atom                    # overloaded specs
@spec parse(atom) :: integer

@callback parse(String.t) :: {:ok, term} | {:error, atom}    # behaviour callback
@macrocallback m(arg :: any) :: Macro.t
@optional_callbacks non_vital_fun: 0
```

Type expressions **(real, typespecs reference, condensed)**:

```elixir
any() none() term() atom() map() pid() port() reference() tuple() float() integer()
neg_integer() non_neg_integer() pos_integer() number() boolean() byte() char() arity()
binary() bitstring() nonempty_binary() charlist() iodata() iolist() keyword() keyword(t)
list(t) nonempty_list(t) maybe_improper_list(t, tail) fun() module() mfa() node() timeout()
no_return() struct() as_boolean(t) String.t() Enum.t()          # remote types

:atom  true  false  nil  1  1..10                  # literal types (atoms, integers, integer ranges)
atom() | pid() | tuple()                           # union with |
[type]  []  [...]  [type, ...]  [key: value_type]  # lists, non-empty, keyword shape
{}  {:ok, type}                                    # tuples
%{}  %{key: t}  %{k_type => v_type}                # maps (required pairs)
%{required(k) => v, optional(k) => v}
%SomeStruct{}  %SomeStruct{key: t}
(-> type)  (t1, t2 -> type)  (... -> type)         # functions
<<>>  <<_::size>>  <<_::_*unit>>  <<_::size, _::_*unit>>   # bitstrings
```

`string()` warns (it means an Erlang charlist); write `String.t()`.

### 5.3 Set-theoretic type notation (inferred, printed, not writable)

**(real, types cheatsheet and gradual-set-theoretic-types reference)**

```elixir
type1 or type2            # union
type1 and type2           # intersection
type1 and not type2       # difference
not type                  # negation
term()  none()            # top, bottom
dynamic()                 # the gradual type: some subset of term(), decided at run time
dynamic(integer() or binary())     # = dynamic() and (integer() or binary()), a bounded range

bitstring() binary() empty_list() integer() float() pid() port() reference()   # indivisible broad types
atom()  :ok  :error  SomeModule  atom() and not nil     # every atom is a singleton type
boolean() = true or false
number()  = integer() or float()

function()  (-> :ok)  (integer() -> boolean())  (binary(), binary() -> binary())
(integer() -> binary()) and (binary() -> atom())        # multi-clause function: intersection

map()  empty_map()
%{name: binary(), age: integer()}            # closed: exactly these keys
%{..., name: binary(), age: integer()}       # open: other keys allowed
%{name: binary(), age: if_set(integer())}    # optional key
%{..., age: not_set()}                       # key known absent (e.g. after Map.delete/2)
%{atom() => binary(), root: integer()}       # domain keys (always optional) + atom key

tuple()  {:ok, binary()}  {binary(), binary(), ...}    # exact and at-least-n tuples
list() = empty_list() or non_empty_list(term())
list(a)  non_empty_list(elem)  non_empty_list(elem, tail)   # improper tail
```

Domain keys are limited to `atom() binary() integer() float() fun() list() map() pid() port() reference() tuple()`. Integers, floats and strings have **no** literal types. Type variables (`when a: term()`), recursive and parametric types appear in the 2024 design paper and are in progress on `main`, not exposed.

The signature form used in the papers, **not accepted by any released compiler** **(real, Castagna & Duboc, LMCS 2026)**:

```elixir
$ {term(), integer(), ..} -> integer()
def second(x), do: elem(x, 1)
```

How the inferred types surface, a 1.20 warning **(real, `CHANGELOG-1.20`)**:

```text
given types:

    %{name: not_set()}

but expected one of:

    dynamic(%{..., name: term()})
```

Erlang/OTP 26 also added a `dynamic()` typespec type (EEP 61) for gradual checkers; it is unrelated to Elixir's checker syntax.

## 6. Data type declarations

### Structs

```elixir
defmodule User do
  @enforce_keys [:email]                       # construction without :email raises
  defstruct [:email, name: "John", age: 27]    # fields without defaults are nil

  @type t :: %__MODULE__{email: String.t(), name: String.t(), age: non_neg_integer()}
end

%User{email: "a@b.c"}                    # construct (unknown keys: compile error)
%{user | age: 28}                        # update (keys must exist)
%User{user | age: 28}                    # struct update: 1.19 requires `user` to be matched as %User{} first
user.age                                 # field access
```

### Sum types

There is no enum or ADT declaration. Variants are atom-tagged tuples, documented with a typespec union. **(sketch)**

```elixir
@type shape :: {:circle, number()} | {:rect, number(), number()}
@type result(t) :: {:ok, t} | {:error, term()}
```

### Exceptions

```elixir
defmodule MyError do
  defexception message: "default message", code: nil   # a struct + Exception behaviour
end

defmodule NotFound do
  defexception [:id]
  @impl true
  def message(%{id: id}), do: "not found: #{id}"       # computed message
end
```

### Protocols (dispatch on data type)

**(real, "Protocols" guide, extended)**

```elixir
defprotocol Size do
  @doc "Calculates the size (and not the length!) of a data structure"
  @fallback_to_any true             # use the Any impl when none matches
  def size(data)
end

defimpl Size, for: BitString do
  def size(string), do: byte_size(string)
end

defimpl Size, for: [List, Tuple] do              # one impl for several types
  def size(list) when is_list(list), do: length(list)
  def size(tuple), do: tuple_size(tuple)
end

defimpl Size, for: Any do                        # used by @fallback_to_any and @derive
  def size(_), do: 0
end

defmodule Point do
  @derive [Size, {Inspect, except: [:secret]}, {JSON.Encoder, only: [:x, :y]}]
  defstruct [:x, :y, :secret]
end
```

Built-in impl targets: `Atom BitString Float Function Integer List Map PID Port Reference Tuple Any` and any struct module.

### Behaviours (module interfaces)

```elixir
defmodule Parser do
  @callback parse(String.t) :: {:ok, term} | {:error, atom}
  @callback extensions() :: [String.t]
end

defmodule JSONParser do
  @behaviour Parser
  @impl Parser
  def parse(str), do: {:ok, str}
  @impl true                         # true = "some behaviour's callback"
  def extensions, do: [".json"]
end
```

### Records (tagged tuples with named fields)

```elixir
require Record
Record.defrecord(:user, name: "meg", age: 25)       # macros user/0,1,2
u = user(age: 26)                                   # {:user, "meg", 26}
user(u, :age)                                       # 26
user(name: n) = u                                   # usable in patterns
Record.extract(:file_info, from_lib: "kernel/include/file.hrl")   # import Erlang .hrl records
```

Modules as types: a module name is an atom, so "a value of a behaviour type" is a module passed as data (`parser.parse(contents)`). There is no `deriving` beyond protocol `@derive`.

## 7. Patterns

Patterns appear in `=`, function heads, `case`, `fn`, `receive`, `with`/`for` (`<-`), `try` (`catch`, `else`), `match?/2`. Guards (`when`) are allowed in all of these except `=`. **(real, patterns-and-guards reference, abridged)**

```elixir
x                          # variable: always binds (rebinds)
_   _unused                # wildcard / ignored variable
^x                         # pin: equals the existing value
1  2.0  :atom  "str"  nil  # literals (numbers match strictly: 1 does not match 1.0)
{:ok, value}               # tuple: same size, elementwise
[a, b]                     # list: same length
[head | tail]              # non-empty list
[first, second | rest]
~c"hello " ++ rest         # charlist prefix (suffix matches are invalid)
"hello " <> rest           # binary/string prefix
<<len::8, data::binary-size(len), rest::binary>>   # bitstring segments (§17.1)
%{name: name}              # map: subset match (%{} matches any map)
%{^key => value}           # map keys: literals or pinned variables only
%User{name: name}          # struct: also checks __struct__
%struct_name{}             # bind the struct's module
%_{}                       # any struct
{x, x}                     # repeated variable: both must be equal
{:ok, %User{} = user}      # nested match: bind the whole and check shape (as-pattern)
user = %User{}             # = is symmetric inside patterns
```

No or-patterns, range patterns, type-test patterns or view patterns: use guards or several clauses.

### Guards

```elixir
def f(x) when is_integer(x) and x > 0, do: :pos
def f(x) when x in [:a, :b], do: :listed          # `in` with a literal list or range
def f(x) when x in 1..10//1, do: :small
def f(%{} = m) when map_size(m) == 0, do: :empty
def f(t) when is_tuple(t) and elem(t, 0) == :ok, do: :ok
def g(v)
    when map_size(v) == 0
    when tuple_size(v) == 0, do: true              # multiple guards: an exception fails only one

defguard is_even(term) when is_integer(term) and rem(term, 2) == 0   # custom guard macro
defguardp is_small(x) when x < 10
```

Allowed in guards: comparison operators, `and`/`or`/`not` (not `&&`/`||`/`!`), arithmetic, `in`/`not in`, type checks, `abs hd tl length map_size tuple_size elem byte_size bit_size div rem round trunc node self is_map_key binary_part min max`, `map.field`, `Bitwise` functions, and macros that expand to these. A guard that raises is false.

## 8. Expressions and control flow

Everything is an expression; blocks return their last value.

```elixir
if cond do a else b end           # any value but nil/false is truthy
if cond, do: a                     # missing else returns nil
unless cond, do: a                 # soft-deprecated in 1.18 (`mix format --migrate` rewrites to if)

case File.read(path) do
  {:ok, body} when byte_size(body) > 0 -> body
  {:ok, _} -> :empty
  {:error, :enoent} -> nil
  {:error, reason} -> raise File.Error, reason: reason, action: "read", path: path
end                                # no match raises CaseClauseError

cond do                            # first truthy condition wins
  x > 10 -> :big
  x > 0 -> :small
  true -> :other                   # catch-all by convention; no match raises CondClauseError
end

with {:ok, a} <- step1(),          # chain matches; a non-match is returned as is...
     b = pure(a),                  # plain matches allowed
     {:ok, c} when c > 0 <- step2(b) do
  {:ok, c}
else                               # ...or handled here
  {:error, reason} -> {:error, reason}
  :not_found -> {:error, :missing}
end
```

### Comprehensions

```elixir
for x <- [1, 2, 3], do: x * 2                          # list
for x <- 1..3, y <- 1..3, x < y, do: {x, y}            # nested generators + filter
for {:ok, v} <- results, do: v                         # pattern generator skips non-matches
for x when x >= 0 <- [1, -2, 3], do: x                 # guard in generator
for <<c <- "abc">>, do: c + 1                          # bitstring generator
for <<r::8, g::8, b::8 <- pixels>>, do: {r, g, b}
for {k, v} <- map, into: %{}, do: {k, v * 2}           # :into any Collectable
for x <- [1, 1, 2], uniq: true, do: x
for x <- list, reduce: 0 do                            # fold
  acc -> acc + x
end
```

### Loops, early exit, blocks

```elixir
Enum.each(list, &IO.puts/1)                  # iteration is library functions or recursion
Enum.reduce_while(list, 0, fn x, acc ->      # early exit
  if x > 10, do: {:halt, acc}, else: {:cont, acc + x}
end)
Stream.iterate(1, &(&1 * 2)) |> Enum.take(5) # lazy
(a = 1; b = 2; a + b)                         # parenthesized block
```

No `while`, `break`, `continue`, `return`, ternary or `do`-notation. `throw`/`catch` (§10) is the non-local exit.

## 9. Operators

Every operator the parser knows, highest precedence first **(real, operators reference)**:

```text
Operator                                        Associativity
@                                               Unary
.                                               Left
+ - ! ^ not                                     Unary
**                                              Left
* /                                             Left
+ -                                             Left
++ -- +++ --- .. <>                             Right
// (only in first..last//step)                  Right
in  not in                                      Left
|> <<< >>> <<~ ~>> <~ ~> <~>                    Left
< > <= >=                                       Left
== != =~ === !==                                Left
&& &&& and                                      Left
|| ||| or                                       Left
=                                               Right
& ...                                           Unary
|                                               Right
::                                              Right
when                                            Right
<- \\                                           Left
=> (only inside %{})                            None
```

Ternary forms: `first..last//step` and `%{map | key => value}`. The grammar states the same table as yecc precedence declarations **(real, `elixir_parser.yrl`, excerpt)**:

```erlang
Right    100 match_op_eol.    %% =
Left     120 or_op_eol.       %% ||, |||, or
Left     130 and_op_eol.      %% &&, &&&, and
Left     160 arrow_op_eol.    %% <<<, >>>, |>, <<~, ~>>, <~, ~>, <~>, <|>
Left     170 in_op_eol.       %% in, not in
Right    200 concat_op_eol.   %% ++, --, +++, ---, <>
Left     230 power_op_eol.    %% **
Nonassoc 300 unary_op_eol.    %% +, -, !, ^, not, ~~~
```

Meanings:

```elixir
1 + 2   5 - 3   2 * 3   7 / 2   #=> 3.5 (always float; div(7, 2) and rem(7, 2) for integers)
2 ** 10                 # power (1.13)
[1] ++ [2]   [1, 2] -- [2]      # list concat / subtract
"a" <> "b"              # binary concat
a and b   a or b   not a        # strict: left side must be boolean
a && b    a || b     !a         # relaxed: truthiness; return an operand
1 == 1.0   1 === 1.0   1 != 2   1 !== 1.0   # equality (=== is strict on int/float)
x < y                   # total order: number < atom < reference < function < port < pid < tuple < map < list < bitstring
"foo" =~ ~r/o+/   "foo" =~ "oo"         # regex or substring match
x in [1, 2]   x not in 1..3
x |> f()                # pipe
^x   x = y   &fun/1   %{m | k: v}   a :: t   x when g   x <- xs   arg \\ default
```

User-defined operators: only the parseable-but-unused ones may be defined (`||| &&& <<< >>> <<~ ~>> <~ ~> <~> +++ --- ...`); `Bitwise` gives meaning to `&&& <<< >>> |||` when imported. No new operator tokens. Deprecated tokens: `^^^`, `~~~`, `<|>` (warn; removal planned for v2.0).

## 10. Errors

```elixir
raise "boom"                                # RuntimeError
raise ArgumentError, message: "bad"         # exception module + fields
raise MyError, code: 42
reraise e, __STACKTRACE__                   # keep original stacktrace
throw(:found)                               # non-local return value
exit(:shutdown)                             # process exit signal

try do
  risky()
rescue
  e in [ArgumentError, KeyError] -> {:error, e}        # errors (exceptions)
  e -> reraise e, __STACKTRACE__
catch
  :throw, value -> value                    # thrown values (kind defaults to :throw)
  :exit, reason -> {:exited, reason}        # exits
  kind, value -> {kind, value}              # :error, :throw or :exit
else
  result -> {:ok, result}                   # runs on success, pattern-matched
after
  cleanup()                                 # always (not on a :kill exit signal)
end

def f(x) do                                 # implicit try in a function body
  risky(x)
rescue
  _ -> :error
end
```

Conventions instead of sugar: `{:ok, v} | {:error, reason}` return values, `fun!` variants that raise, `with` for chaining (§8). No `?` operator, no `defer`. Assertions: `ExUnit.Assertions.assert/1` in tests; `match?/2` as a boolean test; a failed `=` raises `MatchError`. Runtime failure names to recognize: `MatchError FunctionClauseError CaseClauseError CondClauseError WithClauseError BadArityError BadFunctionError BadMapError KeyError ArgumentError ArithmeticError UndefinedFunctionError`.

## 11. Effects, async and concurrency

There is no effect syntax; concurrency is functions over processes.

```elixir
pid = spawn(fn -> work() end)                  # new process
pid = spawn_link(fn -> work() end)             # linked: crashes propagate
{pid, ref} = spawn_monitor(fn -> work() end)   # monitored: get a :DOWN message
send(pid, {:ping, self()})                     # async, never blocks, copies the term

receive do                                     # selective receive: first message matching any clause
  {:pong, from} -> from
  {:DOWN, ^ref, :process, _pid, reason} -> {:died, reason}
after
  5_000 -> :timeout                            # optional timeout (ms or :infinity)
end

Process.flag(:trap_exit, true)                 # links deliver {:EXIT, pid, reason} messages
Process.exit(pid, :kill)                       # cancellation = killing a process
Process.register(pid, :name)                   # registered names
{:via, Registry, {MyRegistry, key}}            # name via a registry module

task = Task.async(fn -> compute() end)         # linked + monitored one-shot process
Task.await(task, 10_000)
Task.async_stream(items, &fetch/1, max_concurrency: 8, timeout: 30_000)
{:ok, agent} = Agent.start_link(fn -> %{} end)

defmodule Server do                            # the generic server behaviour
  use GenServer
  @impl true
  def init(arg), do: {:ok, arg}
  @impl true
  def handle_call(:get, _from, s), do: {:reply, s, s}          # synchronous
  @impl true
  def handle_cast({:set, v}, _s), do: {:noreply, v}            # asynchronous
  @impl true
  def handle_info(:tick, s), do: {:noreply, s, :hibernate}     # any other message
  @impl true
  def terminate(_reason, _s), do: :ok                          # on shutdown, if trapping exits
end
GenServer.call(Server, :get)   GenServer.cast(Server, {:set, 1})

Node.spawn(:"b@host", fn -> work() end)        # distribution: same primitives across nodes
:erpc.call(:"b@host", Mod, :fun, [args])
```

Generators exist only as lazy `Stream`s; there is no `async`/`await` keyword, no channels (mailboxes play that role) and no cancellation token. Resource scopes are function-scoped (`File.open(path, modes, fn f -> ... end)`) or tied to an owner process.

## 12. Ownership and memory syntax

None. Terms are immutable and garbage-collected per process; no references, borrows, lifetimes, move markers, pointers or `unsafe` blocks exist. `^` is the pin operator, not a reference. Mutable shared state is a closed set of library APIs (`:ets`, `:atomics`, `:counters`, `:persistent_term`, the process dictionary via `Process.put/2`), and native memory exists only behind NIFs (§16). See [memory](memory.md).

## 13. Modules and visibility

```elixir
defmodule MyApp.Accounts do                   # a module per defmodule; files are not modules
  @moduledoc "Accounts context."

  alias MyApp.Accounts.{User, Token}          # User => MyApp.Accounts.User
  alias MyApp.Repo, as: R
  import Ecto.Query, only: [from: 2]          # call without the module prefix
  import Bitwise                              # only:/except: also take :functions | :macros | :sigils
  import String, except: [split: 2]
  require Logger                              # needed to use a module's macros
  use GenServer, restart: :transient          # require + __using__/1 code injection

  defmodule Token do                          # nested: defines MyApp.Accounts.Token and aliases it
    defstruct [:value]
  end

  def public_fun, do: __MODULE__              # def = exported; defp = private
  defp private_fun, do: :ok
  defmacro public_macro(x), do: x
  defmacrop private_macro(x), do: x
  defdelegate size(t), to: Enum, as: :count   # forwarding

  @timeout 5_000                              # attribute as compile-time constant
  @external_resource "priv/data.json"         # recompile when this file changes
  @compile {:inline, private_fun: 0}
  @deprecated "Use new_fun/0 instead"
  @dialyzer {:nowarn_function, public_fun: 0}
  @on_load :init_nif
  @nifs [add: 2]                              # (since 1.16)
end

:lists.reverse([1, 2])                        # Erlang modules are lowercase atoms
Elixir.String.upcase("a") == String.upcase("a")
apply(mod, :fun, [args])                      # dynamic call; mod.fun(args) also works on a variable
```

Packages are Mix projects; dependencies are declared in `mix.exs` **(sketch)**:

```elixir
defp deps do
  [
    {:phoenix, "~> 1.8"},
    {:jason, "~> 1.4", optional: true},
    {:my_lib, path: "../my_lib"},
    {:dep, git: "https://example.com/dep.git", tag: "v1.0"}
  ]
end
```

There is no namespace mechanism beyond dotted aliases; `MyApp.Accounts` and `MyApp.Accounts.User` are unrelated modules.

## 14. Metaprogramming syntax

### 14.1 The quoted AST

Every Elixir expression is one of these values **(real, syntax reference, "The Elixir AST")**:

```elixir
:foo  42  13.1  "hello"  [1, 2, 3]  {"hello", :world}   # literals quote to themselves
{name_or_expr, metadata, args_list}                      # a call
{name, metadata, context_atom}                           # a variable
```

The forms, each with its quoted value **(real, syntax reference and "Quote and unquote" guide)**:

```elixir
quote do: sum(1, 2, 3)        #=> {:sum, [], [1, 2, 3]}
quote do: sum()               #=> {:sum, [], []}
quote do: sum                 #=> {:sum, [], Elixir}                     # variable, context Elixir
quote do: 1 + 2               #=> {:+, [context: Elixir, imports: [{1, Kernel}, {2, Kernel}]], [1, 2]}
quote do: foo.bar(1, 2, 3)    #=> {{:., [], [{:foo, [], Elixir}, :bar]}, [], [1, 2, 3]}   # remote call
quote do: foo.(1, 2, 3)       #=> {{:., [], [{:foo, [], Elixir}]}, [], [1, 2, 3]}         # anonymous call
quote do: Foo.Bar.Baz         #=> {:__aliases__, [], [:Foo, :Bar, :Baz]}
quote do: {1, 2}              #=> {1, 2}                                 # 2-tuples are literal
quote do: {1, 2, 3}           #=> {:{}, [], [1, 2, 3]}
quote do: <<1, 2, 3>>         #=> {:<<>>, [], [1, 2, 3]}
quote do: %{1 => 2, 3 => 4}   #=> {:%{}, [], [{1, 2}, {3, 4}]}
quote do 1; 2; 3; end         #=> {:__block__, [], [1, 2, 3]}
quote do: Foo.{Bar, Baz}      #=> {{:., [], [{:__aliases__, [], [:Foo]}, :{}]}, [], [{:__aliases__, [], [:Bar]}, {:__aliases__, [], [:Baz]}]}

quote do
  case 1 do
    2 -> 3
    4 -> 5
  end
end
#=> {:case, [], [1, [do: [{:->, [], [[2], 3]}, {:->, [], [[4], 5]}]]]}

quote do
  fn
    1, 2 -> 3
    4, 5 -> 6
  end
end
#=> {:fn, [], [{:->, [], [[1, 2], 3]}, {:->, [], [[4, 5], 6]}]}

quote do: if(true, do: :this, else: :that)    # do-end blocks are just a keyword argument
#=> {:if, meta, [true, [do: :this, else: :that]]}                  # (metadata elided)
```

Only `do`, `else`, `after`, `catch`, `rescue` may appear as block keywords. Metadata is a keyword list (`line:`, `column:`, `context:`, `imports:`, `counter:`, `generated:`, and token metadata such as `closing:` when parsing with `token_metadata: true`). Round-tripping: `Code.string_to_quoted/2`, `Macro.to_string/1`, `Code.eval_quoted/2`.

### 14.2 quote, unquote, escape

```elixir
number = 13
quote do: 11 + unquote(number)               # inject a value as AST
fun = :hello
quote do: unquote(fun)(:world)               # inject a call name
inner = [3, 4, 5]
quote do: [1, 2, unquote_splicing(inner), 6] # splice a list
Macro.escape(%{hello: :world})               #=> {:%{}, [], [hello: :world]}  (funs/refs cannot be escaped)

quote bind_quoted: [x: x] do                 # evaluate x once, bind it inside
  IO.inspect(x)
end
quote location: :keep, do: ...               # keep caller-facing file/line in stacktraces
quote unquote: false, do: ...                # treat unquote literally
quote context: SomeMod, generated: true, do: ...
```

### 14.3 Macros and hygiene

```elixir
defmacro macro_unless(clause, do: expression) do      # args arrive as AST
  quote do
    if(!unquote(clause), do: unquote(expression))
  end
end

defmacro interference, do: quote(do: var!(a) = 1)     # break variable hygiene on purpose
alias!(Foo)                                           # break alias hygiene
Macro.var(:x, nil)   Macro.unique_var(:x, __MODULE__) # build variables
__CALLER__  __ENV__  __MODULE__  __DIR__              # compile-time environment
Macro.expand(ast, __CALLER__)   Macro.expand_once(ast, __ENV__)
def unquote(name)(), do: unquote(value)               # unquote fragments: generate functions in a loop
```

Macros must be `require`d or `import`ed by the caller; there are no global rewrites or reader macros.

### 14.4 Module attributes, hooks and code injection

```elixir
defmacro __using__(opts) do                  # what `use ThisModule, opts` injects
  quote do
    import unquote(__MODULE__)
    @before_compile unquote(__MODULE__)
    Module.register_attribute(__MODULE__, :tests, accumulate: true)
  end
end

@before_compile Mod          # Mod.__before_compile__(env) macro; result appended to the module
@after_compile Mod           # Mod.__after_compile__(env, bytecode)
@after_verify Mod            # Mod.__after_verify__(module), after cross-module verification (1.14)
@on_definition {Mod, :fun}   # called for each def/defp/defmacro clause with its AST
@on_load :fun                # run when the module is loaded
defoverridable [init: 1]     # allow redefinition; super(args) calls the injected version
@derive [Inspect]            # ask protocols to generate impls
```

### 14.5 Custom sigils

```elixir
def sigil_i(string, []), do: String.to_integer(string)       # ~i(13)
def sigil_i(string, [?n]), do: -String.to_integer(string)    # ~i(42)n
defmacro sigil_SQL({:<<>>, _meta, [string]}, _mods) do          # macro sigil sees the AST
  quote do: MySQL.parse!(unquote(string))                      # e.g. parse at compile time
end
import MySigils, only: :sigils
```

Reflection: `Mod.__info__(:functions)`, `Code.fetch_docs/1`, `Module.get_attribute/2` (at compile time), `function_exported?/3`, `Code.ensure_loaded?/1`.

## 15. Specification and proof syntax

No contracts, invariants, refinements or proofs. What exists:

```elixir
@spec f(integer()) :: integer()          # checked only by Dialyzer (external)
def f(x) when is_integer(x) and x >= 0   # guards: runtime preconditions the type checker reads

@doc """
    iex> MyMod.double(2)
    4
"""                                       # doctest: run by `doctest MyMod` in a test module

defmodule MyModTest do
  use ExUnit.Case, async: true
  doctest MyMod
  describe "double/1" do
    setup do: {:ok, n: 2}
    @tag :slow
    test "doubles", %{n: n} do
      assert MyMod.double(n) == 4
      assert {:ok, _} = MyMod.parse("1")
      refute MyMod.double(n) == 5
      assert_raise ArgumentError, fn -> MyMod.double(:x) end
      assert_receive {:done, _}, 1_000
    end
  end
end

use ExUnitProperties                       # StreamData library
property "reverse is an involution" do
  check all list <- list_of(integer()) do
    assert Enum.reverse(Enum.reverse(list)) == list
  end
end
```

`use ExUnit.Case, async: true, parameterize: [%{x: 1}, %{x: 2}]` runs a module once per parameter set (1.18).

## 16. Foreign interface

```elixir
:crypto.hash(:sha256, "data")               # any Erlang function: no FFI needed

defmodule MyNif do                           # a NIF: native code loaded into the VM
  @on_load :load_nifs
  @nifs [add: 2]
  def load_nifs, do: :erlang.load_nif(~c"./priv/my_nif", 0)
  def add(_a, _b), do: :erlang.nif_error(:not_loaded)   # replaced when the .so loads
end

defmodule MyRust do                          # Rustler (library) generates the stubs (sketch)
  use Rustler, otp_app: :my_app, crate: "my_rust"
  def add(_a, _b), do: :erlang.nif_error(:nif_not_loaded)
end

System.cmd("ffmpeg", ["-i", input, output])                            # run an OS process
port = Port.open({:spawn_executable, path}, [:binary, args: ["--x"]])  # a port: byte stream
send(port, {self(), {:command, "data"}})
```

There is no per-target `extern` form; the BEAM is the only target. Gleam packages can be Mix dependencies on `main` (1.22, requires Gleam 1.19+).

## 17. Language-specific forms

### 17.1 Bitstrings in full

Segment syntax: `value::type-modifier-size(n)-unit(m)`, options joined by `-` in any order. **(real, `Kernel.SpecialForms.<<>>/1` docs, abridged)**

```elixir
<<1, 2, 3>>                        # default type integer, size 8
<<0, "foo">>                       # a string literal expands to its bytes
<<"foo"::utf16>>                   # <<0, 102, 0, 111, 0, 111>>
<<102, rest::binary>>              # binaries must be tagged at run time
<<102::unsigned-big-integer-size(8), rest::binary>>   # equivalent spellings
<<102::8-integer-big-unsigned, rest::binary>>
<<x::8>> == <<x::size(8)>>
<<x::8*4>> == <<x::size(8)-unit(4)>>                  # size * unit shortcut

# types:      integer float bits bitstring binary bytes utf8 utf16 utf32
# modifiers:  signed unsigned (default) | big (default) little native
# units:      integer/float 1 bit, binary 8 bits; float size*unit ∈ {16, 32, 64}

<<int::integer-signed>> = <<-100>>                               # int = -100
<<name::binary-size(5), " the ", species::binary>> = "Frank the Walrus"
<<name::binary-size(^name_size), _::binary>> = bin                # pin required for outer vars (1.20)
<<n::size(8), name::binary-size(n), rest::binary>> = bin           # earlier segments in scope
<<a::1, b::3, c::4>> = <<0b1_010_1111>>                            # sub-byte fields: a bitstring
<<?h, ?i>> == "hi"
```

Only the last binary segment may omit its size. Typespec form: `<<_::size, _::_*unit>>`.

### 17.2 Access, nested update and ranges as slices

```elixir
map[:key]   keyword[:key]   map.key           # Access (nil if missing) vs field (raises)
get_in(data, [:users, Access.at(0), :name])
put_in(data.users.alice.age, 30)               # path syntax in a macro
update_in(data, [:counts, :a], &(&1 + 1))
{old, new} = get_and_update_in(data[:a], &{&1, &1 + 1})
String.slice("hello", 1..-2//1)   Enum.slice(list, 2..)
```

### 17.3 Templates (EEx, HEEx)

```elixir
EEx.eval_string("Hi <%= name %>", name: "Ana")    # EEx: <%= expr %>  <% code %>  <%!-- comment --%>

~H"""
<ul :if={@items != []}>
  <li :for={item <- @items}>{item.name}</li>       # HEEx (LiveView): {expr} interpolation (LiveView 1.0+)
</ul>
<.button phx-click="save">Save</.button>           # function component call
"""
```

### 17.4 Erlang syntax for Elixir readers

Elixir code calls Erlang modules daily (`:ets`, `:gen_tcp`, `:crypto`), and docs, stacktraces and OTP sources are in Erlang. **(sketch; forms from the Erlang reference manual)**

```erlang
-module(counter).                    % one module per file; attributes start with -
-export([start/0, bump/2]).          % explicit export list of Name/Arity
-include_lib("kernel/include/file.hrl").
-define(TIMEOUT, 5000).              % preprocessor macro, used as ?TIMEOUT; ?MODULE is built in

-type state() :: #{count := non_neg_integer()}.      % := required key, => optional key
-spec bump(pid(), integer()) -> integer().

start() ->
    spawn(fun() -> loop(#{count => 0}) end).         % fun(Args) -> Body end

bump(Pid, By) when is_integer(By) ->                 % clauses: guards with `when`
    Pid ! {bump, By, self()},                        % ! is send; `,` sequences expressions
    receive
        {count, N} -> N
    after ?TIMEOUT -> timeout
    end.                                             % `.` ends a function

loop(#{count := C} = State) ->                       % map match uses :=
    receive
        {bump, By, From} ->
            From ! {count, C + By},
            loop(State#{count := C + By})            % map update (key must exist)
    end.
```

```erlang
Var  _Ignored  _           % variables start uppercase or _; bound once (no rebinding)
atom  'Quoted Atom'        % atoms start lowercase; true/false are atoms; no nil (undefined by convention)
"abc"                      % a STRING IS A CHARLIST here (Elixir ~c"abc")
<<"abc">>  <<"é"/utf8>>    % binaries (Elixir "abc"); segment type after /: <<X:8/integer-little>>
~"abc"  ~b"abc"            % sigils: utf8 binary (OTP 27)
"""
triple-quoted string       % (OTP 27)
"""
[H | T]   {ok, V}   #{k => v}     % list, tuple, map
M#{k => v}   M#{k := v}           % map put / update
-record(user, {name, age = 0}).   % tuple-based record: {user, Name, Age}
#user{name = "x"}   U#user.name   U#user{age = 1}
-record #user{name, age = 0}.     % native record (OTP 29, experimental)
X =:= Y   X =/= Y   X == Y   X /= Y   X =< Y   X >= Y      % note =< and /=
div  rem  band  bor  bxor  bsl  bsr  bnot  andalso  orelse  not  xor
case Expr of P1 when G1 -> B1; P2 -> B2 end          % clauses separated by ;
if X > 0 -> pos; true -> nonpos end                  % if takes guards only
try Expr of {ok, V} -> V catch error:Reason:Stack -> {err, Reason, Stack} after done() end
maybe {ok, A} ?= f(), {ok, B} ?= g(A), A + B else E -> E end   % like Elixir's with (default since OTP 27)
[X * 2 || X <- L, X > 0]                              % list comprehension
<< <<(X*2)>> || <<X>> <= Bin >>                        % binary comprehension
#{K => V || K := V <- M}                              % map comprehension (OTP 26)
[X || X <:- L]                                        % strict generator: non-match is an error (OTP 28)
[A + B || A <- As && B <- Bs]                         % zip generators (OTP 28)
fun lists:reverse/1   fun reverse/1                   % function references (Elixir &:lists.reverse/1)
mod:fun(Args)                                         % remote call (Elixir :mod.fun(args))
```

Name mapping when reading: Erlang `lists:map(F, L)` is Elixir `:lists.map(f, l)`; the Elixir module `String` is the Erlang atom `'Elixir.String'`; Erlang `undefined` often appears where Elixir uses `nil`; an Erlang error `{badmatch, V}` is Elixir's `MatchError`, `function_clause` is `FunctionClauseError`, `badarg` is `ArgumentError`, `undef` is `UndefinedFunctionError`.

## 18. A complete file

**(sketch)** An inventory server: struct, types, protocol impl, GenServer, `with`, guards, binary parsing, comprehension, sigils, an exception.

```elixir
defmodule Shop.Inventory do
  @moduledoc """
  Stock levels per SKU, held by one process.

      iex> {:ok, _} = Shop.Inventory.start_link([])
      iex> Shop.Inventory.load("A1:3\\nB2:0")
      :ok
  """
  use GenServer
  require Logger
  alias __MODULE__.Item

  defmodule Item do
    @enforce_keys [:sku]
    defstruct [:sku, qty: 0]
    @type t :: %__MODULE__{sku: String.t(), qty: non_neg_integer()}
  end

  defmodule OutOfStock do
    defexception [:sku]
    @impl true
    def message(%{sku: sku}), do: "out of stock: #{sku}"
  end

  ## Client API

  def start_link(opts), do: GenServer.start_link(__MODULE__, %{}, Keyword.put_new(opts, :name, __MODULE__))

  @spec load(String.t()) :: :ok | {:error, {:bad_line, String.t()}}
  def load(text) when is_binary(text) do
    items =
      for line <- String.split(text, "\n", trim: true) do
        with [sku, qty] <- String.split(line, ":"),
             true <- String.match?(sku, ~r/^[A-Z]\d+$/),
             {n, ""} when n >= 0 <- Integer.parse(qty) do
          {:ok, %Item{sku: sku, qty: n}}
        else
          _ -> {:error, {:bad_line, line}}
        end
      end

    case Enum.find(items, &match?({:error, _}, &1)) do
      nil -> GenServer.call(__MODULE__, {:load, Enum.map(items, fn {:ok, i} -> i end)})
      error -> error
    end
  end

  @spec take!(String.t(), pos_integer()) :: non_neg_integer()
  def take!(sku, n \\ 1) when is_integer(n) and n > 0 do
    case GenServer.call(__MODULE__, {:take, sku, n}) do
      {:ok, left} -> left
      :out_of_stock -> raise OutOfStock, sku: sku
    end
  end

  ## Server callbacks

  @impl true
  def init(state), do: {:ok, state}

  @impl true
  def handle_call({:load, items}, _from, state) do
    Logger.info("loaded #{length(items)} items")
    {:reply, :ok, Map.merge(state, Map.new(items, &{&1.sku, &1}))}
  end

  def handle_call({:take, sku, n}, _from, state) do
    case state do
      %{^sku => %Item{qty: qty} = item} when qty >= n ->
        {:reply, {:ok, qty - n}, %{state | sku => %{item | qty: qty - n}}}
      _ ->
        {:reply, :out_of_stock, state}
    end
  end
end

defimpl String.Chars, for: Shop.Inventory.Item do
  def to_string(%{sku: sku, qty: qty}), do: "#{sku} x#{qty}"
end
```

## 19. Syntax that changed recently or is unstable

```text
1.15  multi-letter uppercase sigils (~HTML); undefined variables no longer become zero-arity calls
      (opt back with :on_undefined_variable, itself deprecated in 1.19); `...` as a call name deprecated;
      formatter and Inspect print charlists as ~c"..."
1.16  @nifs attribute; ~R/.../ deprecated in favor of ~r
1.17  set-theoretic type checking begins (warnings only); single-quoted charlists 'abc' warn (use ~c);
      escaping the closing delimiter in uppercase sigils deprecated; `left..right` in patterns/guards
      without //step deprecated; decreasing ranges without explicit step (10..1) deprecated;
      Duration and integers in uppercase sigils
1.18  `unless` soft-deprecated (mix format --migrate rewrites it); unquote inside a quote used as a pattern
      or guard deprecated; mixed-script identifiers need "_" separators (UTS #55); parameterized test modules
1.19  struct update %URI{uri | ...} requires uri to be matched as %URI{} first; ~~~ warns
1.20  type inference of all constructs (no new syntax); <<x::size(^var)>> requires the pin for outer
      variables
1.21 (rc.0)  import of Erlang modules with only: :sigils; atom interpolation :"a#{b}" soft-deprecated (String.to_unsafe_atom/1); chained `in`/`not in`
      parsed left-associative; precedence fix for unary operators applied to do-end blocks
1.22 (main)  Gleam dependencies in Mix; __deriving__/2 in the protocol replaces __deriving__/3 in Any
```

Deprecated but still parsed (warning): `'charlist'`, single quotes around atoms/keywords/calls (`:'a'`, `'a': 1`, `Mod.'f'()`; exact version not established here), `^^^`, `~~~`, `<|>`, `not x in y` (write `x not in y`). Planned and unreleased: typed structs (roadmap milestone 2) and set-theoretic function signatures, written with `$` in the papers (milestone 3); typespecs would then move to a separate library. Experimental on the Erlang side: native records (OTP 29).

## Sources

- Elixir `main` (1.22.0-dev, commit of 2026-12-20) and `v1.20`/`v1.21` branches: `lib/elixir/pages/references/syntax-reference.md`, `operators.md`, `patterns-and-guards.md`, `typespecs.md`, `gradual-set-theoretic-types.md`, `naming-conventions.md`, `unicode-syntax.md`; `pages/cheatsheets/types-cheat.cheatmd`; `pages/getting-started/*.md` (optional syntax, sigils, protocols, structs, comprehensions, processes, try/catch); `pages/meta-programming/*.md`. https://github.com/elixir-lang/elixir
- Grammar and tokenizer: `lib/elixir/src/elixir_parser.yrl` (precedence declarations, terminals), `lib/elixir/src/elixir_tokenizer.erl` (number bases, deprecation warnings for `^^^`, `~~~`, `<|>`, single quotes).
- `lib/elixir/lib/kernel/special_forms.ex` (`<<>>` segment types, units, modifiers; special-form list), `kernel.ex` (`@doc since:` for `then`, `tap`, `dbg`, ranges, guards), `module.ex` (`@nifs` since 1.16, compile callbacks).
- Changelogs v1.15–v1.21 and `main` `CHANGELOG.md`: deprecations and version tags in §19.
- Hexdocs references (same text, rendered): https://hexdocs.pm/elixir/syntax-reference.html, https://hexdocs.pm/elixir/operators.html, https://hexdocs.pm/elixir/patterns-and-guards.html, https://hexdocs.pm/elixir/typespecs.html, https://hexdocs.pm/elixir/gradual-set-theoretic-types.html
- Castagna, Duboc, *Guard Analysis and Safe Erasure Gradual Typing* (LMCS 2026), https://arxiv.org/abs/2408.14345 — the `$` signature notation.
- Erlang/OTP `master` reference manual (`system/doc/reference_manual/`: expressions, data types, records, native records, typespecs, macros) and OTP 26–29 release notes (map comprehensions, triple-quoted strings and sigils, `maybe` by default, zip and strict generators, native records, `dynamic()` EEP 61). https://www.erlang.org/doc/system/reference_manual.html
- Not verified against a primary source here: the exact version in which single-quoted atoms began to warn; HEEx `{}` interpolation version (from LiveView 1.0 general knowledge); the Rustler stub form; StreamData syntax (library docs not read).
