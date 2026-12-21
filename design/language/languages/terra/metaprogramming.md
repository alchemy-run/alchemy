# Terra: metaprogramming

Terra's metaprogramming is the language: every Terra function, type, quote and symbol is a value of a separate, dynamically typed meta-language (Lua, run by LuaJIT), and Lua code that runs before the Terra code is compiled decides what that code is. This page covers the two-language model, quotes and escapes, the precise phase rule and its classic mistakes, types as Lua values, exotypes (user-computed layouts and methods), macros, compile-time reflection, a DSL compiler end to end, and a scorecard. Back to [overview](overview.md). The cross-language comparison of staging systems is on [staging-compared](staging-compared.md).

Snippets marked **(real)** are copied or lightly abridged from a cited source (the Terra docs in the repository's `docs/` folder, which is the source of terralang.org; the test suite under `tests/`; the compiler `src/terralib.lua`; or the papers). **(sketch)** marks code written for this page and never run. Terra was not installed or run.

---

## 1. Two languages, one file

A Terra source file (`.t`) is a Lua program. Top-level statements are Lua; the keyword `terra` introduces a function in the low-level, statically typed object language, and that function is itself a Lua value.

```lua
-- This top-level code is plain Lua code.
function printhello()
    print("Hello, Lua!")
end
printhello()

C = terralib.includec("stdio.h")

-- The keyword 'terra' introduces a new Terra function.
terra hello(argc : int, argv : &rawstring)
    C.printf("Hello, Terra!\n")
    return 0
end

hello(0,nil)                              -- called from Lua: JIT compiled with LLVM first
hello:disas()                             -- Terra functions are Lua values you can inspect
terralib.saveobj("helloterra",{ main = hello })   -- or write an executable with no Lua inside
```

**(real, `docs/index.md`)**

| | Lua (meta-language) | Terra (object language) |
| --- | --- | --- |
| Typing | Dynamic | Static, C-like, monomorphic |
| Memory | Garbage collected (LuaJIT) | Manual (`malloc`/`free`) |
| Runs | In the LuaJIT VM while the program is being built | As LLVM machine code, JIT or ahead of time |
| Needs the other at run time | Calls Terra through LuaJIT's FFI | No: Terra code "can run independently of Lua's runtime" (PLDI 2013) |

A **meta-language** is the language a program generator is written in; the **object language** is the language of the code it generates. **Multi-stage programming** (MSP) is writing a program whose parts run at different times, with earlier stages building and running code for later ones. Terra is *heterogeneous* MSP: the two stages are different languages.

### "Zig comptime, but the compile-time language is Lua"

The analogy holds for what each can compute; it breaks on three points that matter for a language design.

| | Zig `comptime` ([zig/metaprogramming.md](../zig/metaprogramming.md#3-compile-time-code-execution)) | Terra |
| --- | --- | --- |
| Compile-time language | Zig itself (same types, same checker) | Lua (dynamically typed, GC, full I/O) |
| What generators produce | Values folded into code; types via `@Type` | Untyped Terra syntax trees (quotes), types, whole functions |
| When the program is compiled | Once, ahead of time | Interleaved with Lua execution: a Lua program can generate, compile and call Terra code, then generate more |
| Compile-time I/O | Only `@embedFile`/`@import` | Anything Lua can do (`io.open`, `io.popen("uname")`) |
| Guarantee about generated code | It is type-checked like any Zig code | It is type-checked when the generator runs; the generator itself is never checked |

The last row is the essential trade-off. The SNAPL 2015 paper states it: "While it gives up the advantage of type checking the program entirely ahead-of-time, it also adds a lot of flexibility."

---

## 2. Quotes, escapes, symbols

Terra takes MetaML's vocabulary (PLDI 2013 cites Taha and Sheard) with Lua syntax.

| MSP concept | Terra syntax | Lua value |
| --- | --- | --- |
| **Quote** (build code without running it) | `` `expr `` and `quote stmts [in exprs] end` | `terraquote` |
| **Escape** (splice a meta-level value into code) | `[luaexpr]`, block form `escape ... emit q ... end` | — |
| **Symbol** (a fresh variable name, like Lisp's `gensym`) | `symbol(type, name)` | `terrasymbol` |
| **Label** (a fresh goto label, field or method name) | `label(name)` | `terralabel` |
| **Run** (compile and execute) | Calling the function from Lua, `f:compile()`, `terralib.saveobj` | — |

### Escapes

The Lua expression in brackets runs when the enclosing Terra function is *defined*, and its result is converted to Terra code.

```lua
function get5()
    return 5
end
terra foobar()
    return [ get5() + 1 ]
end
foobar:printpretty()
> output:
> foobar0 = terra() : {int32}
>     return 6
> end
```

**(real, `docs/getting-started.md`)**

An escape may return several values (a Lua list), which splice into an argument list or a statement block, and may choose fields and methods by name:

```lua
terra return123()
    --escape appends 2 values:
    return 1, [ {2,3} ]
end

local myfield = "foo"
local mymethod = "bar"
terra fieldsandfunctions()
    var fields = myobj.[myfield]
    var methods = myobj:[mymethod]()
end
```

**(real, `docs/getting-started.md`)**

The block form runs arbitrary Lua and emits quotes one at a time:

```lua
terra foo()
    var c = 3
    escape
        local a = 1
        for i = 1,10 do
            emit quote c = c + a end
        end
    end
    return c
end

assert(foo() == 13)
```

**(real, `tests/blockescape.t`)**

### Quotes

A backtick builds one expression; `quote … end` builds statements, and `quote … in e end` builds statements that end in a value.

```lua
function addone(a)
    --return quotation that
    --represents adding 1 to a
    return `a + 1
end
terra doit()
    var first = 1
    --call addone to generate
    --expression first + 1 + 1
    return [ addone(addone(first)) ]
end

myquote = quote
    var a = foo()
    var b = bar()
in
    a + b
end
```

**(real, `docs/getting-started.md`)**

### Names are escapes by default

Any bare name in Terra code is sugar for an escape, and so is a chain `a.b.c` over Lua tables. That is how `C.printf` and namespaces work with no Terra namespace feature.

```lua
local N = 4
terra powN(a : double)
    var r = 1
    for i = 0, N do
        r = [r] * [a]
    end
    return [r]
end
```

**(real, `docs/getting-started.md`, the de-sugared form of `powN`)** Here `[N]` (written `N`) becomes the constant `4`, while `[r]` and `[a]` are symbols that become references to the Terra variables.

### Symbols break hygiene on purpose

`var a` inside a quote is **hygienic** (a macro or quote cannot accidentally capture or be captured by a user's variable of the same name). To let one quote define a variable another quote uses, create a symbol in Lua and escape it in both.

```lua
local a = symbol(int)

defineA = quote
        var [a] = 3
    end

twiceA = `2*a

terra doit()
    defineA
    return twiceA
end
```

**(real, `docs/getting-started.md`, with the type argument that has been required since 2016)** Symbols also generate parameter lists of computed length:

```lua
local rest = {symbol(int),symbol(int)}

terra doit(first : int, [rest])
    return first + [rest[1]] + [rest[2]]
end
```

**(real, `docs/getting-started.md`)**

---

## 3. The phase rule, precisely

**Lexical scope is shared across the stages.** The 2013 paper calls this the key design decision: "the evaluation of Lua and the generation of Terra code share the same lexical environment and variable references are hygienic across the two languages." The rule, as the PLDI 2013 *Terra Core* semantics and the current compiler implement it:

| Step | When | What happens |
| --- | --- | --- |
| **Specialization** | When Lua *evaluates* a `terra`, `quote` or `struct` expression | Every escape, type annotation and bare name that resolves to a Lua value is evaluated **once**, in the current Lua environment. Lua values become Terra constants, references, or spliced code; Terra-bound names are seen by Lua as fresh symbols |
| **Type checking** | Eagerly, right after specialization (since 2016) | Types are checked; **macros** and type properties run here |
| **Linking** | Before compilation | Every referenced function must be defined |
| **Compilation** | Lazily: first call from Lua, `:compile()`, `:getpointer()`, `:disas()`, `saveobj` | LLVM IR, optimized at `-O3`, machine code |
| **Execution** | Independent of Lua's environment and store | Changing a Lua variable now has no effect |

The formal rules are a big-step semantics with three judgments: `L` (evaluate Lua), `S` (specialize Terra) and `T` (run Terra). The two that define the phase rule are **(real, PLDI 2013 Fig. 2, rendered in ASCII)**:

```
           e  Σ1  --L-->  ē  Σ2
(SEsc)   ---------------------------           an escape runs Lua and splices its value
           [e] Σ1 --S-->  ē  Σ2

           [x] Σ1 --S-->  ē  Σ2
(SVar)   ---------------------------           a bare name behaves as if escaped
            x  Σ1 --S-->  ē  Σ2
```

and Terra evaluation (`T`) runs over its own environment, not the Lua store Σ, which is the "separate evaluation" property.

### Eager specialization, by example

The value is taken when the function is defined, not when it runs. **(real, `docs/getting-started.md`)**

```lua
local N = 4
terra powN(a : double)
    var r = 1
    for i = 0, N do
        r = r * a
    end
    return r
end
N = 3
--powN still computes the 4th power
```

The README adds: "it is strongly recommended that you don't change the value of Lua variables that appear in Terra code once they are initialized." The paper explains why it is eager: if specialization were lazy, the value captured would depend on whether the function happened to be called before or after `x1 := 1`, "which would lead to surprising results"; re-specializing on every change would be "large compiler overheads that would be difficult to track down".

A loop that constructs functions therefore constructs *different* functions, each closed over that iteration's values. **(real, `tests/eager.t`)**

```lua
local fn = terra() return 0 end

for i = 1,10 do
	fn = terra() return fn() + 1 end
end

local test = require("test")
test.eq(fn(),10)
```

Each new `fn` captures the *previous* `fn` value at its definition, so the result is a chain of ten functions returning 10.

### Classic mistakes

| Mistake | What happens | Source |
| --- | --- | --- |
| Mutating a Lua variable after a Terra function used it | Silently ignored: the old value was baked in | `powN` above |
| Treating a Terra variable as a value inside an escape (`[x + 1]` where `x` is a Terra `var`) | `x` is a symbol (a Lua object), so Lua arithmetic on it fails at definition time; write `` [`x + 1] `` | docs: "Outside of a Terra expression, they do not have a concrete value" |
| Calling a plain Lua function from Terra | Rejected; cast it first | see the error below |
| Passing an effectful argument to a macro | The quote is spliced as often as the macro uses it, so `times2(up())` calls `up()` twice | docs, §6 below |
| Defining a variable with `var a` in one quote and using `a` in another | Hygiene renames it; the second quote sees an undefined variable. Use `symbol` + `var [a]` | docs |
| Using a symbol outside the block that defines it | "definition of variable with symbol … is not in scope in this context" | `tests/fails/symbolvar3.t` |
| Smuggling a quote out of the macro call it came from (scope extrusion) | Same error when it is spliced elsewhere | `tests/fails/quoteescape.t` |
| A Lua statement between two mutually recursive `terra` definitions | Splits the declaration group; the first function cannot see the second | README "Mutual Recursion" |
| A recursive function without a return type | "referenced function needs an explicit return type (it is recursively referenced or used before its own defintion)." | `terralib.lua` |

The Lua-function case, with both messages the type checker reports **(real message strings, `src/terralib.lua` `asterraexpression`)**:

```
lua object of type function not understood by terra code.
to call a lua function from terra first use terralib.cast to cast it to a terra function type.
```

The 2016 release notes explain the rule: "A common inscrutable error was accidentally calling a Lua function from Terra when that function was meant to be escaped, or was intended to be a macro. To avoid this situation, we reject attempts to call Lua functions directly."

### Scope extrusion is caught, late

**Scope extrusion** is when generated code refers to a variable outside the scope that binds it, usually because a quote was stored in a mutable place and spliced somewhere else. Terra lets Lua store quotes anywhere, so it can happen; the compiler checks every variable reference against its binders when it type-checks the function that receives the quote. **(real, `tests/fails/quoteescape.t`, which the test suite expects to fail)**

```lua
q = nil

foo = macro(function(a)
	q = a
	return `0
end)

terra bar()
	var a = 8
	return foo(a)
end

terra baz()
	return q        -- q is the quote `a`, whose binder lives in bar
end
```

The check is in `semanticcheck` **(real, `src/terralib.lua`)**:

```lua
if e:is "var" then
    local definition = symbolenv:localenv()[e.symbol]
    if not definition then
        diag:reporterror(e, "definition of variable with symbol ",e.symbol, " is not in scope in this context")
    end
```

This is the same guarantee BER MetaOCaml gives ("Scope extrusion detected at …"), reached differently: MetaOCaml raises at the splice, Terra when the receiving function is checked. Neither checks it statically ([staging-compared](staging-compared.md)).

---

## 4. Types are Lua values

Every type annotation is a Lua expression that must evaluate to a Terra type object, so `typedef` is assignment and a generic type is a Lua function. **(real, `docs/getting-started.md`)**

```lua
local function an_integer_expression()
    return int
end
terra foo(a : an_integer_expression())
--            ~~~~~~~~~~~~~~~~~~~~~~~ any Lua expression can go here

local number = int -- no special typedef

function Complex(typ)
    return struct { real : typ, imag : typ }
end

terra doit()
    var intcomplex : Complex(int) = {1,2}
    var dblcomplex : Complex(double) = { 1.0, 2.0 }
end
```

### Templates are memoized Lua functions

Each `struct` expression creates a new nominal type, so a type constructor must be memoized to return the *same* type for the same argument. **(real, `docs/_terraforcpp.txt`)**

```lua
function X(T)
    local struct X {
        myt : T
    }
    terra X:foo(t : T)
        self.myt = t
    end
    return X
end
-- only generate one struct per unique 'T'
X = terralib.memoize(X)

var x : X(int)
```

`terralib.memoize` keys on Lua equality of the arguments. Primitive types, pointers, arrays, vectors, function types and tuples are interned by the compiler (`unique` in the type definitions below), so `X(&int)` called twice hits the cache.

### The type language, as data

The compiler declares its own ASTs and types in ASDL (an algebraic-data-type description language, the same one CPython uses), and ships the ASDL library to users. The `Type` sum is the whole object-language type system **(real, `src/terralib.lua`)**:

```
Type = primitive(string type, number bytes, boolean signed)
     | pointer(Type type, number addressspace) unique
     | vector(Type type, number N) unique
     | array(Type type, number N) unique
     | functype(Type* parameters, Type returntype, boolean isvararg) unique
     | struct(string name)
     | niltype #the type of the singleton nil (implicitly convertable to any pointer type)
     | opaque #an type of unknown layout used with a pointer (&opaque) to point to data of an unknown type (i.e. void*)
     | error #used in compiler to squelch errors
     | luaobjecttype #type of expressions that hold temporary luaobjects in the compiler, removed during typechecking
```

`struct` is the only non-interned former: it is the hook for everything user-defined (§5). The object types themselves are on [type-system](type-system.md).

### Reflection API on types

| Call | Returns |
| --- | --- |
| `t:isprimitive()`, `isintegral`, `isfloat`, `ispointer`, `isarray`, `isvector`, `isstruct`, `isfunction`, `isunit`, … | Predicates |
| `t.type`, `t.N`, `t.parameters`, `t.returntype` | Components |
| `t:getentries()` | A struct's fields (computed, see §5) |
| `t:complete()` | Force layout; runs `__getentries` and `__staticinitialize` |
| `t.methods`, `t.metamethods` | The method table and property table (plain Lua tables) |
| `terralib.sizeof(t)`, `terralib.offsetof(t, f)` | Layout facts, completing the type |
| `terralib.typeof(cdata)` | The Terra type of a LuaJIT value |
| `quote:gettype()` | The type of a quoted expression (available because checking is eager) |

---

## 5. Exotypes: types whose layout and behaviour are computed

An **exotype** is a struct whose memory layout and operations are answered by Lua functions the type checker calls when it needs them. The PLDI 2014 paper defines it as a tuple of *property functions*:

```
(() → MemoryLayout) ∗ (Op0 → Quote) ∗ ... ∗ (Opn → Quote)
```

**(real, PLDI 2014 §3)** One function computes the layout; the others take an operation on the type (method call, `+`, cast, call) and return the Terra code that implements it. A **meta-object protocol** (MOP) is a language interface that lets programs redefine how objects behave (Lua's metatables, CLOS); exotypes are a MOP that runs at compile time and produces low-level code. In the current implementation they are "the only mechanism for creating user-defined Terra types", and `struct` syntax desugars to them.

### The properties

| Property | Kind | Called when | Default |
| --- | --- | --- | --- |
| `__getentries(self)` | Lua fn | First time the layout is needed (memoized) | `self.entries` from the `struct` syntax |
| `__staticinitialize(self)` | Lua fn | After the type is complete, before user code resumes (vtables, offsets) | none |
| `__getmethod(self, name)` | Lua fn | Every static `obj:name(...)` or `T.name` | `self.methods[name]`, then `__methodmissing` |
| `__methodmissing(name, obj, ...)` | macro | A method not in the table | error |
| `__entrymissing(name, obj)` | macro | `obj.name` for a field that doesn't exist | error |
| `__cast(from, to, exp)` | Lua fn | A conversion no built-in rule covers | error |
| `__for(iterable, body)` | Lua fn | `for x in obj do` (experimental) | error |
| `__add`, `__sub`, … `__eq`, `__lt`, `__apply`, `__select` | Terra fn or macro | Operators, calls, `terralib.select` | error |
| `__typename(self)` | Lua fn | Error messages, `tostring` | the display name |
| `__setentry`, `__update`, `__luametatable` | — | Field/indexed assignment; Lua-side view | **Undocumented**; found in `terralib.lua` |

### A layout read from a file at compile time

**(real, PLDI 2014 §3)**

```lua
Student2.metamethods.__getentries = function()
    local file = io.open("data.csv","r") --e.g. name,year
    local titles = split(",",file:read("*line"))
    local data = split(",",file:read("*line"))
    local entries = {}
    for i,field in ipairs(titles) do --loop over entries in titles
        --is the data a string or an integer?
        local type = tonumber(data[i]) and int or rawstring
        entries[i] = { field = field, type = type}
    end
    return entries
end
```

The layout is a C-like struct with no boxing, decided by data the compiler read. This is the F# type-provider idea at the level of raw memory; the papers cite F# type providers as related work, with the difference that providers run ahead of time and produce CLR objects.

### Methods invented on demand

Setters generated from a method name, during type checking **(real, PLDI 2014 §3)**:

```lua
Student2.metamethods.__methodmissing = macro(function(name,self,arg)
    local field = string.match(name, "set(.*)")
    if field then
        return quote self.[field] = arg end
    end
    error("unknown method: "..name)
end)
```

The current test suite pins the simplest form **(real, `tests/methodmissing.t`)**:

```lua
struct A {
	a : int
}

A.metamethods.__methodmissing = macro(function(methodname,obj,anarg)
	print(methodname)
	return `anarg + [string.byte(methodname,1,1)]
end)

terra foobar()
	var a : A
	return a:a(3) + a:b(4)
end

assert(foobar() == 202)
```

### A generic proxy with no run-time cost

`Array(T)` forwards every method of `T` to each element. In Lua with metatables this ran 18× slower than hand-written C++; as an exotype it "generate[s] the same code as the hand-written C++ proxy, and run[s] at the same speed" (PLDI 2014 §4). **(real)**

```lua
Array = memoize(function(T)
    local struct ArrayImpl {
        data : &T,
        N : int
    }
    ArrayImpl.metamethods.__methodmissing =
        macro(function(methodname,selfexp,...)
            local args = terralib.newlist {...}
            return quote
                var self = selfexp
                for i = 0,self.N do
                    self.data[i]:[methodname]([args])
                end
            end
        end)
    return ArrayImpl
end)
```

### Why properties are lazy

`struct Tree { data : int, children : Array(Tree) }` makes `Tree`'s layout depend on `Array(Tree)`'s layout, and `Array(Tree)`'s `print` depend on `Tree`'s `print`. Eagerly computing all of one type's properties first would create a false cycle. The paper's resolution: each property is "a lazily evaluated function. The compiler queries an individual property of a type only when it is needed", and the compiler memoizes each answer. It proves a termination theorem for this: if each property terminates given the properties it asks for, and the set of distinct property queries is finite ("closed universe"), a lookup ends in a value or a cycle error. Unbounded families (`__getmethod` inventing a new name per call) break the second condition, so "we cap the depth of property lookup" in practice.

The paper's guidance for authors is the part that generalizes: write property functions "in a functional style" because "the writer of a property does not control when it is queried", and query other properties "only when they are needed". The compiler's own memoization message, if a property recurses on itself **(real string, `src/terralib.lua`)**: `recursively calling getentries on type, or using a type whose getentries failed`.

### Struct decorators

A struct definition can name a Lua function to run on the new type (`structdef = (luaexpression? metatype, …)` in the AST). The standard library uses it to attach allocation and destruction methods **(real, `lib/std.t`)**:

```lua
local struct Vector(S.Object) {
    _data : &T;
    _size : uint64;
    _capacity : uint64;
}
```

`S.Object(T)` installs `alloc`, `salloc` (stack allocation with a `defer`), `destruct` and `delete`. This is undocumented on the website; see [memory §9](memory.md#9-resources-that-are-not-memory).

### Class systems are libraries

Inheritance with interfaces, implemented with `__getentries`/`__staticinitialize` (layout, vtables) and `__cast` (subtyping): "within 1% of analogous C++ code" for invocation, "only 250 lines of Terra code" (PLDI 2013 §6.3). The subtype rule **(real, PLDI 2013)**:

```lua
class.metamethods.__cast = function(from,to,exp)
    if from:ispointer() and to:ispointer() then
        if issubclass(from.type,to.type) then
            return `[to](exp) --cast expression to 'to' type
        elseif implementsinterface(from.type,to.type) then
            local imd = interfacemetadata[to.type]
            return `&exp.[imd.name] --extract subobject
        end end
    error("not a subtype")
end
```

The compiler tries every applicable `__cast` and keeps the first that does not raise a Lua error. That makes subtyping a search over user code, with failures reported as "user-defined cast failed: …" lines.

---

## 6. Macros receive typed quotes

A macro is a Lua function called *during type checking* for each call site; its arguments are quotes of the argument expressions, already type-checked, so it can branch on their types.

```lua
local times2 = macro(function(a)
    -- a is a Terra quote
    return `a + a
end)

terra doit()
    var a = times2(3)
    -- a == 6
end
```

**(real, `docs/getting-started.md`)** Because the argument is code, not a value, `times2(up())` runs `up()` twice; the docs show it returning `3` where a function would return `2`.

Type-directed code, from the exotypes paper **(real)**:

```lua
printnum = macro(function(num)
    local format
    if num:gettype() == float then
        format = "%f"
    else
        format = "%d"
    end
    return `C.printf([format],[num])
end)
terra printint(a : int) printnum(a) end
```

A type passed to a macro arrives as a quote too; `:astype()` recovers it. **(real, `docs/getting-started.md`)**

```lua
new = macro(function(typquote)
    local typ = typquote:astype()
    return `[&typ](C.malloc(sizeof(typ)))
end)
```

Macros can build *types* from argument types, which is how Terra gets value-level polymorphism without generics in the object language **(real, `tests/gettype.t`)**:

```lua
function makestuff(a)
	local T = a:gettype()
	local struct ST {
		a : T
	}
	return `ST { a }
end

makestuff = macro(makestuff)

terra useit()
	return makestuff(true).a,makestuff(3.0).a
end
```

Built-ins such as `sizeof`, `terralib.intrinsic` and inline assembly (`terralib.asm`) are themselves macros in `terralib.lua`. The docs summarize: "macros are just syntax sugar for escapes where each argument to the escape is quoted."

### Escape or macro?

| | Escape `[e]` | Macro `m(x)` |
| --- | --- | --- |
| Runs | At specialization (definition) | At type checking (also at definition, since 2016; per call site) |
| Sees | Lua values; Terra variables as symbols | Typed quotes (`:gettype()`, `:asvalue()`, `:islvalue()`) |
| Typical use | Loop unrolling, splicing generated statements | Type-dependent code, operators on exotypes |

---

## 7. When type checking happens (the papers are out of date here)

The 2013 and 2014 papers describe **eager specialization, lazy type checking**: "Semantically, typechecking occurs every time a function is run. In practice, we cache the result." The 2016-03-25 release changed this. **(real, `CHANGES.md`)**

> This release changes when typechecking of Terra functions and quotations occurs. Previously, typechecking was done 'lazily', that is, it ran right before a Terra function was actually used. Instead, the current version typechecks eagerly --- immediately when a function or quotation is defined. This includes all meta-programming such as evaluating escapes and running macros.

The stated reasons: errors "tended to get reported very far from the creation of the statement that caused them", and generators could not ask the type of a quote they had just built. After the change they can **(real, `CHANGES.md`)**:

```lua
local function genadd(a,b)
    local sum = `a + b
    print("the type of sum is",sum:gettype())
    -- use the type to do whatever you want
    return sum
end
```

Costs of the change: declarations need types (`terra f :: {int,int} -> int`), symbols need types, recursive functions need return types, and structs must be defined before use, except that a run of consecutive `terra`/`struct` definitions with no Lua statement in between is processed as one group. What stays lazy:

| Lazy today | Trigger |
| --- | --- |
| Exotype properties (`__getentries`, `__staticinitialize`, `__getmethod`) | First need during checking or completion |
| LLVM compilation and JIT | First call from Lua, `:compile()`, `:getpointer()`, `:disas()`, `:printstats()` |
| "Readiness" (all callees defined, all types complete) | Just before compilation (`readytocompile`) |

`func:resetdefinition(g)` may replace a body until the function has been compiled; after that "cannot reset a definition of function that has already been compiled". The website's front page still says "An escape is evaluated when a Terra function is _compiled_" (`docs/index.md`), contradicting `api.md` ("when the surrounding Terra code is _defined_ (note: this is different from macros which run when a function is _compiled_)") and the 2016 change; and `api.md` refers to an "asynchronous compilation" section that does not exist. The assignment brief's phrase "typechecking happens lazily, at first call or `:compile()`" describes pre-2016 Terra.

---

## 8. Reflection on functions and code

Because functions are Lua objects, Lua can inspect them at every level of the pipeline.

| Call | Shows |
| --- | --- |
| `f:printpretty()` | The specialized, type-checked tree as Terra-like text |
| `q:printpretty()` | A quote (typed since 2016) |
| `f:gettype()` | Function type: `.parameters`, `.returntype` |
| `f:disas()` | Optimized LLVM IR and machine code |
| `f:printstats()` | Compile and JIT times |
| `f:isdefined()`, `f:isextern()` | Status |
| `f.definition` | The typed AST (ASDL nodes; not a documented API) |
| `terralib.lookupsymbol(ip, &info)`, `lookupline` | From a machine address back to function name and line (Terra-side, at run time) |

```
> add1:disas()
definition     {double}->{double}

define double @add111(double) {
entry:
  %1 = fadd double %0, %0
  ret double %1
}

assembly for function at address 0xa2ef030
0:      vaddsd  XMM0, XMM0, XMM0
4:      ret
```

**(real, `docs/getting-started.md`)** The stability policy excludes this output: "the output of `:printpretty()`, `:disas()`, etc. … may change between versions."

### Reflection inside a compiled Terra program: none built in

A Terra binary saved with `saveobj` contains no type descriptors and no code trees. Run-time type identity has to be generated by the meta-program. The C++ guide's RTTI recipe **(real, abridged, `docs/_terraforcpp.txt`)**:

```lua
-- no build-in equivalents, you can build your own:
local nextid = 0
local function addtypeid(T)
    T.entries:insert(1,{"_typeid",int})
    T.metamethods._typeid = nextid
    terra T:init()
        self._typeid = nextid
    end
    nextid = nextid + 1
end
local function dynamic_cast(T)
    local tid = T.metamethods._typeid
    return terra(v : &opaque)
        var id = typeid(v)
        if id == tid then
            return [&T](v)
        end
        return nil
    end
end
dynamic_cast = terralib.memoize(dynamic_cast)
```

The pattern generalizes: anything the runtime needs to know about types (field names for a serializer, a schema hash) is computed in Lua and emitted as Terra constants or code. With the JIT, the "runtime" can still be Lua: a program can inspect, regenerate and recompile while it runs, which is how the PLDI 2013 auto-tuner times candidate kernels and keeps the fastest.

---

## 9. Deriving code from types: a serializer

Derivation (generating an operation from a type's structure, like `deriving` in Haskell) is ordinary Lua recursion over `getentries`. **(real, PLDI 2014 Fig. 5)**

```lua
createwrite = memoize(function(T)
    if T:isstruct() then
        local function emitPointers(self,obj)
            local stmts = {}
            local function addEntry(elemtype,elemexp)
                if elemtype:ispointer() then
                    local fn = createwrite(elemtype.type)
                    table.insert(stmts,quote fn(self,elemexp) end)
                elseif elemtype:isstruct() then
                    local entries = elemtype:getentries()
                    for _,e in ipairs(entries) do
                        addEntry(e.type,`elemexp.[e.field])
                    end end end
            addEntry(T,obj)
            return stmts
        end
        local terra write(self : &Serializer, obj : &T)
            self:writebytes([&uint8](obj),sizeof(T))
            [emitPointers(self,obj)]
        end
        return write
    elseif T:isarray() then ...)
```

Performance on a 1.28 MB scene graph: baseline 627 MB/s vs Kryo's 432 MB/s; with an inlined writer, 2.37 GB/s; with fused struct copies, 7.00 GB/s, "11 times faster than Kryo", in under 200 lines for both directions (PLDI 2014 §7.1; same machine, Core i7-3720QM, 2014). The other exotype case studies: an x86 dynamic assembler built from DynAsm's encoding tables, 3–20× faster than Chrome's hand-written assembler in 2,100 lines; reverse-mode automatic differentiation that generates a tape-record type per operator (comparable speed to Stan, 25% less tape memory, 493 vs 1,187 lines); and a probabilistic programming language where `__apply` assigns each call site a distinct address at compile time.

---

## 10. Staging a DSL compiler end to end

### The docs' Brainfuck compiler

A Lua function reads a string and returns a Terra function; the "compiler" is a loop that emits quotes **(real, abridged, `docs/index.md`)**:

```lua
local function compile(code,N)
    local function body(data,ptr)
        local stmts = terralib.newlist()
        local jumpstack = {}
        for i = 1,#code do
            local c = code:sub(i,i)
            local stmt
            if c == ">" then
                stmt = quote ptr = ptr + 1 end
            elseif c == "+" then
                stmt = quote data[ptr] = data[ptr] + 1 end
            elseif c == "." then
                stmt = quote C.putchar(data[ptr]) end
            elseif c == "[" then
                local target = { before = symbol(), after = symbol() }
                table.insert(jumpstack,target)
                stmt = quote
                    ::[target.before]::
                    if data[ptr] == 0 then
                        goto [target.after]
                    end
                end
            elseif c == "]" then
                local target = table.remove(jumpstack)
                stmt = quote
                    goto [target.before]
                    :: [target.after] ::
                end
            -- '<', '-', ',' omitted
            end
            stmts:insert(stmt)
        end
        return stmts
    end
    return terra()
        var data : int[N]
        for i = 0, N do data[i] = 0 end
        var ptr = 0
        [ body(data,ptr) ]
    end
end
```

(The docs use `symbol()` for labels; since 2016 that must be `label()`, because `symbol` requires a type. This page's copy keeps the docs' text.)

### An expression language with ASDL, staged (sketch)

The pattern Regent and Darkroom use at scale: an IR described with the bundled ASDL library, Lua passes over it, and one function from IR to quotes.

```lua
-- (sketch) uses the documented asdl API; not run
local asdl = require 'asdl'
local E = asdl.NewContext()
E:Define [[
   Exp = Num(number v)
       | Var(string name)
       | Add(Exp lhs, Exp rhs)
       | Mul(Exp lhs, Exp rhs)
]]

-- an ordinary Lua optimization pass over the IR
local function fold(e)
  if e.kind == "Add" or e.kind == "Mul" then
    local l, r = fold(e.lhs), fold(e.rhs)
    if l.kind == "Num" and r.kind == "Num" then
      return E.Num(e.kind == "Add" and l.v + r.v or l.v * r.v)
    end
    return E[e.kind](l, r)
  end
  return e
end

-- the "interpreter", staged: returns Terra code instead of a number
local function gen(e, env)               -- env: name -> Terra symbol
  if e.kind == "Num" then return `[e.v]
  elseif e.kind == "Var" then return `[env[e.name]]
  elseif e.kind == "Add" then return `[gen(e.lhs, env)] + [gen(e.rhs, env)]
  else return `[gen(e.lhs, env)] * [gen(e.rhs, env)] end
end

local function compileexp(e, names)
  local params = terralib.newlist()
  local env = {}
  for _, n in ipairs(names) do
    local s = symbol(double, n); params:insert(s); env[n] = s
  end
  return terra([params]) : double return [gen(fold(e), env)] end
end

local f = compileexp(E.Add(E.Var "x", E.Mul(E.Num(2), E.Num(3))), {"x"})
-- f:printpretty() would show: return x + 6
```

`gen` is an interpreter whose result is code: Taha's slogan "A staged interpreter is a translator" (*A Gentle Introduction to Multi-stage Programming*, §3.4). Amin and Rompf's *Collapsing Towers of Interpreters* (POPL 2018) push the same idea through several interpreters at once with **stage polymorphism**: one evaluator, parameterized by a `lift` operation, that either computes or generates code. Terra's version is less principled (nothing checks `gen`) but shows the engineering shape: a model checker or verifier that interprets user models can be turned into a generator of specialized checking code by making its `eval` return quotes.

### Extending the parser

DSLs get their own syntax through the language-extension API: a Lua table names entry keywords, and its `expression`/`statement` function receives a lexer **(real, `docs/api.md`)**:

```lua
local sumlanguage = {
  name = "sumlanguage"; --name for debugging
  -- list of keywords that will start our expressions
  entrypoints = {"sum"};
  keywords = {"done"}; --list of keywords specific to this language
  expression = function(self,lex)
    local sum = 0
    lex:expect("sum")
    if not lex:matches("done") then
      repeat
        local v = lex:expect(lex.number).value
        sum = sum + v
      until not lex:nextif(",")
    end
    lex:expect("done")
    return function(environment_function)
      return sum
    end
  end;
}
```

```lua
import "lib/sumlanguage" --active the new parsing rules
result = sum 1,2,3 done
```

**(real, `docs/api.md`)** `import` is lexically scoped, entry points of two imported languages must not overlap, `lex:luaexpr()`/`lex:terraexpr()`/`lex:terrastats()` re-enter the host grammars, and `lex:ref(name)` declares which Lua variables the DSL reads so the constructor's environment table contains them. Regent is built this way: "Regent overloads a number of keywords—most notably, the `task` keyword—allowing the Regent language to interoperate seamlessly with both Lua and Terra" (Regent, SC 2015, §5).

### Case studies

| DSL | Built in Terra | What staging bought |
| --- | --- | --- |
| Orion (PLDI 2013) | Image stencils; operator overloading on Lua tables builds an IR, Terra quotes generate loops | Schedules (inline, materialize, line-buffer, vectorize) change independently of the algorithm: area filter 3.4×, fluid solver 2.3× vs hand-written C |
| Darkroom (SIGGRAPH 2014) | "implemented as a library in the Terra language"; image pipelines to ASIC/FPGA (Verilog) and CPU | "The compiler is implemented using Terra to generate low-level CPU code including vectors and threads" |
| Regent (SC 2015) | Task-parallel language over Legion's logical regions; a co-embedded parser extension | Region-aware vectorization with Terra vector types; "performance comparable to hand-tuned Legion". Still shipped in Legion 26.12.0 (2026-12-18), built against Terra |
| Opt (TOG 2017) | Non-linear least squares in graphics; generates GPU Gauss–Newton/Levenberg–Marquardt solvers | Energies of "tens of lines" become solvers "competitive in performance with the best published hand-tuned" ones; its README pins Terra release-2016-03-25 |
| Ebb (2016) | Physical simulation DSL (successor to Liszt, cited in the 2016 release notes) | Not read for this page |

---

## 11. Limits

| Limit | Consequence |
| --- | --- |
| Generators are untyped Lua | A generator can produce ill-typed Terra for some inputs; you find out when that input is tried. PLDI 2014: "it is still not possible to guarantee that they will work for all intended inputs" |
| Quotes are untyped values in Lua | No `Code<T>`: a Lua function cannot state that it returns an `int` expression |
| Scope extrusion | Possible (quotes are ordinary Lua values), caught when the receiving function is checked |
| Lua side effects at compile time | Unrestricted, uncached, unrecorded: `io.popen`, files, globals. No hermeticity, no build graph knows about them |
| Lua values baked as constants | Numbers and strings are fine; Lua-allocated aggregates become **raw pointers into Lua's heap** (§12) |
| Property-function discipline | Must be pure-in-effect and lazy, by convention only |
| Undocumented hooks | `__setentry`, `__update`, `__luametatable`, struct decorators, `__toterraexpression` on Lua metatables, `T.definition` trees |
| Docs drift | Front page and API reference disagree on when escapes run; papers describe pre-2016 checking |

---

## 12. Cross-stage values that do not travel

**Cross-stage persistence** (CSP) is a later stage using a value computed by an earlier stage. Terra's rule is "convert by value at definition": numbers, booleans, strings, functions, globals and types become constants or references. One case is a pointer: "If a Lua `cdata` aggregate of Terra type `T` is referenced directly in Terra code, the value in Terra code will be an lvalue reference of type `T` to the Lua-allocated memory that holds that aggregate" (`docs/api.md`). The code generator writes pointer constants as integers **(real, `src/tcompiler.cpp`)**:

```cpp
} else if (typ->type->isPointerTy()) {
    Constant *ptrint = ConstantInt::get(
            CU->getDataLayout().getIntPtrType(*CU->TT->ctx),
            *(const intptr_t *)data);
    r = ConstantExpr::getIntToPtr(ptrint, typ->type);
```

(analysis) In JIT use that is a fast, correct reference into the live process. Written to an object file with `saveobj`, the same function contains an address from the generating process; nothing in `saveobj` rejects it. This is exactly the online/offline distinction Kiselyov draws for MetaOCaml's CSP ("In the online mode, the generator is still running … the value to lift is still present"; offline, lifting a reference cell or an open channel has no meaning), and it is the question a language with shipped closures must answer by type ([staging-compared](staging-compared.md)).

---

## 13. Scorecard against the six goals

| Goal | Terra | Why |
| --- | --- | --- |
| Dependent types | **None in the type system; simulated by staging** | Object types cannot mention values. A Lua function can compute a type from any meta-level value (`Vec(double, 3)`, a schema from a CSV), so types depend on *compile-time* values, unchecked |
| Mapped types | **Strong, at the meta level** | `__getentries` and Lua loops over `getentries()` build any record from any other (`Partial`, SoA from AoS, renamed fields); nothing checks the mapping |
| Runtime type reflection | **Strong in Lua, none in compiled Terra** | Lua sees every type (`getentries`, `terralib.typeof`); a standalone binary has no type information unless generated (RTTI recipe) |
| Runtime code reflection | **Strong in Lua (pre-compilation), none after** | `printpretty`, typed quotes, `definition` trees, `disas`; compiled Terra code cannot see its own source or tree |
| Literal types | **None** | `3` is `int`, `"a"` is `&int8`; no singleton or union types. Enums are Lua tables of constants (`docs/_terraforcpp.txt`) |
| Derived structural types | **Strong** | Exotypes, memoized type constructors, macros that create structs from argument types, generated serializers and AD tapes |

The pattern: Terra scores high on everything that can be done *before* the object program exists, and low on everything that must hold *inside* it, because all of its expressiveness lives in an unchecked meta-language.

## What to take, what to leave (as options)

| Option | Gain | Cost |
| --- | --- | --- |
| A separate, dynamically typed meta-language (Terra's choice) | Generators are easy to write; the object language stays tiny ("Terra itself is only around 15k lines", SNAPL 2015) | Generators unchecked; two languages to learn; errors appear per input |
| The same language at both stages (Zig, Scala 3, Lean, MetaOCaml) | One type system checks generators and generated code | The language must be expressive enough to be its own meta-language |
| Shared lexical scope with eager specialization | Templates, namespaces and conditional compilation are just variables, tables and `if` | Mutation after definition is silently ignored; order of definition matters |
| Lazy, memoized type properties (exotypes) | Composable type constructors over recursive types; unbounded method sets | Order of queries is not under the author's control; termination by convention plus a depth cap |
| Typed quotes (`quote:gettype()`) via eager checking | Generators branch on types of code they built | Every declaration needs a type up front |
| Scope-extrusion check at use | Catches leaked open code with a source location | Not static; detected only on the path that splices it |
| Lua values converted by value at definition | A simple CSP rule | Pointers into the generator's heap are not portable to saved binaries; an option is a kind (`data` vs `cap`) that decides what may cross |
| Parser extensions keyed by entry keyword | Whole DSLs (Regent) embed with host-language interop | Global keyword space per scope; DSL types invisible to the host checker |

## Questions this raises

1. **Typed generators or untyped ones?** Terra shows how far untyped generation goes (HPC DSLs, exotypes) and where it bites (per-input failures). If deploy-time code in the new language builds runtime closures, is the deploy stage's code checked against the runtime stage's types (MetaOCaml, Scala) or checked only when generated (Terra, Wing's synthesis)?
2. **What is a cross-stage value?** Terra converts by value and silently bakes pointers. A deploy stage that captures a bucket handle needs the opposite answer for offline use: capture an identity, re-bind at run time ([design §8.2](../../design.md#82-closure-serialization)).
3. **Lazy type properties as the model for infrastructure types?** A resource whose attribute shape comes from a provider schema is an exotype with `__getentries` reading the schema. Can that be done with a checked, hermetic property function?
4. **When does checking run?** Terra moved from lazy to eager checking for error locality and typed quotes. That supports eager checking of each stage's code as it is produced.
5. **Should the verifier be staged?** The `gen` sketch in §10 is the shape of turning an interpreter over user models into a compiler of per-model checkers.

## Sources

All read 2026-12-20 from a shallow clone of `github.com/terralang/terra` at commit 97e1791 (2026-08-18), which contains the website sources and the three Terra papers.

- `docs/getting-started.md` (in full): quotes, escapes, symbols, macros, scoping, types as Lua values, error examples. Published at https://terralang.org/getting-started.html
- `docs/api.md` (in full): reflection API, exotype properties, escapes, compile-time conversions, language extensions, ASDL. https://terralang.org/api.html
- `docs/index.md` (in full): BF compiler, templating, class-system pointers; the out-of-date "escape is evaluated when … compiled". https://terralang.org/
- `docs/_terraforcpp.txt` (in full): C++ equivalents, RTTI, templates, enums. https://terralang.org/terraforcpp.html
- `README.md` (sections not duplicated in getting-started), `CHANGES.md` (in full; the 2016 eager-typechecking change), `STABILITY.md` (in full).
- `src/terralib.lua` (read: ASDL definitions, macro/quote/symbol code, struct layout, `defineobjects`, `semanticcheck`, `asterraexpression`, casts, error strings), `src/tcompiler.cpp` (constant emission), `lib/std.t` (in full).
- Tests: `eager.t`, `methodmissing.t`, `getmethod.t`, `gettype.t`, `usercast.t`, `abouttocompile.t`, `blockescape.t`, `quote9.t`, `defer.t`, and `fails/` `quoteescape.t`, `symbolvar3.t`, `recfn.t`, `f0.t`, `escapeerr.t`, `cast.t`, `incomplete.t`.
- DeVito, Hegarty, Aiken, Hanrahan, Vitek, *Terra: A Multi-Stage Language for High-Performance Computing*, PLDI 2013 (`docs/pldi071-devito.pdf`, read in full): Terra Core semantics, design decisions, DGEMM, Orion, class systems, AoS/SoA.
- DeVito, Ritchie, Fisher, Aiken, Hanrahan, *First-class Runtime Generation of High-performance Types using Exotypes*, PLDI 2014 (`docs/pldi083-devito.pdf`, read in full): properties, laziness, termination theorem, serializer, assembler, AD, PPL.
- DeVito, Hanrahan, *The Design of Terra*, SNAPL 2015 (`docs/snapl-devito.pdf`, read in full): compartmentalized runtimes, glue-free interop, meta-programmed by default.
- Slaughter, Lee, Treichler, Bauer, Aiken, *Regent*, SC 2015, http://regent-lang.org/images/regent2015.pdf (read: abstract, §4.7, §5, evaluation setup).
- Hegarty et al., *Darkroom*, SIGGRAPH 2014, https://graphics.stanford.edu/papers/darkroom14/darkroom14.pdf (implementation section).
- DeVito et al., *Opt*, TOG 2017, https://arxiv.org/pdf/1604.06525 (abstract; text extraction lost the body); Opt README at https://github.com/niessner/Opt (Terra version pin).
- Legion repository, https://github.com/StanfordLegion/legion `language/README.md`, `language/install.py`, release list (Regent still built on Terra; legion-26.12.0 on 2026-12-18).
- Taha, *A Gentle Introduction to Multi-stage Programming* (2004), CiteSeerX PDF (§1–3.5): brackets/escape/run, staged interpreters.
- Kiselyov, *MetaOCaml: ten years later – System description*, Science of Computer Programming 250 (2026), https://okmij.org/ftp/meta-programming/design-10.pdf (abstract, §2, §4.1, §5–5.1): scope extrusion detection, CSP, online vs offline.
- Amin, Rompf, *Collapsing Towers of Interpreters*, POPL 2018, https://www.cs.purdue.edu/homes/rompf/papers/amin-popl18.pdf (abstract, §1–3): stage polymorphism.
- In this repo: [zig/metaprogramming.md](../zig/metaprogramming.md), [design.md](../../design.md).

Not verified: Terra was not run, so no error message here was produced by running the compiler; messages are quoted from source strings, docs, and the release notes. Ebb's paper was not read (the fetched arXiv id was wrong). The `fold`/`gen` sketch was not run.
