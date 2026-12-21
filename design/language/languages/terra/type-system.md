# Terra: type system

Terra's object-language types are C's, with small changes for Lua: sized integers, a strict `bool`, pointers, fixed arrays, SIMD vectors, nominal structs with unions inside, tuples, function pointers, and no `void`. There are no generics, enums, sum types, literal types, refinements or ownership in the object language: every type is monomorphic, and all abstraction over types happens in Lua, which computes them ([metaprogramming §4](metaprogramming.md#4-types-are-lua-values)). Implicit conversions are more permissive than the docs suggest. Back to [overview](overview.md).

Snippets are **(real)** when copied from the Terra docs (`docs/` in the repository, published at terralang.org), tests or compiler source, and **(sketch)** otherwise.

---

## 1. Values and data

### Variables, multiple assignment, multiple returns

Variables are declared with `var`, optionally typed; an uninitialized variable is undefined until assigned. **(real, `docs/getting-started.md`)**

```lua
terra myfn()
    var a : int = 3
    var b : double         -- undefined until assigned
    var c : double, d = 3, 4.5
    a,b = b,a              -- right-hand side evaluated first: a swap
end
```

Several return values form a tuple, which can be destructured. **(real)**

```lua
terra sort2(a : int, b : int) : {int,int} --the return type is optional
    if a < b then
        return a, b
    else
        return b, a
    end
end

terra doit()
    var ab : {int,int} = sort2(4,3)
    var a : int, b : int = sort2(4,3)
end
```

### No `void`, no `const`, no references

`{}` (the empty tuple) is the unit return type. There is no `const` for variables ("const doesn't exist for variables"), and no C++ references: "references do not exist … instead '.' works like -> on pointers" (`docs/_terraforcpp.txt`).

---

## 2. Numbers and text

| Type | Meaning |
| --- | --- |
| `int8`…`int64`, `uint8`…`uint64` | Sized integers |
| `int`, `uint` | 32-bit (`print(int)` shows `int32`); "should only be used when the particular size is not important" |
| `float`, `double` | IEEE 754 |
| `bool` | Separate from integers |
| `intptr`, `ptrdiff` | Pointer-sized integers |
| `rawstring` | `&int8`, the type of string literals |
| `opaque` | Unknown layout; `&opaque` is `void*` |

Literals: **(real, `docs/getting-started.md`)**

```
3 is an int, 3. is a double, 3.f is a float, 3LL is an int64, 3ULL is a uint64,
"a string" or [[ a multi-line long string ]] is an &int8,
nil is the null pointer for any pointer type, true and false are bool
```

### `bool` is strict

"Unlike C, all control-flow explicitly requires a `bool` and integers are not explicitly convertible to `bool`." **(real)**

```lua
if 3 then end -- ERROR 3 is not bool
if 3 == 0 then end -- OK! 3 == 0 is bool
var a : bool = [bool](3)
```

`and`/`or`/`not` are logical (short-circuit) on `bool` and bitwise (eager) on integers: "`1 and 3` --Eagerly evaluated bitwise and".

### Implicit conversions are wide

The docs say "Most implicit conversions from C are also valid in Terra." The implementation goes further: any primitive converts implicitly to any other non-`bool` primitive, including narrowing and float-to-integer. **(real, `src/terralib.lua` `insertcast`)**

```lua
if ((typ:isprimitive() and exp.type:isprimitive()) or
    (typ:isvector() and exp.type:isvector() and typ.N == exp.type.N)) and
   not typ:islogicalorvector() and not exp.type:islogicalorvector() then
    return createcast(exp,typ), true
elseif typ:ispointer() and exp.type:ispointer() and typ.type == terra.types.opaque then --implicit cast from any pointer to &opaque
    return createcast(exp,typ), true
elseif typ:ispointer() and exp.type == terra.types.niltype then --niltype can be any pointer
```

So `var a : int8 = 300` and `var i : int = 3.7` are accepted without a cast (inferred from this code; not run). The docs show the float case as intended: `var a = arrayof(int,3,4.5,4) -- 4.5 will be cast to an int`. Arithmetic on mixed types uses C-like promotion (`typemeet`): the wider integer wins, signed and unsigned of equal width give unsigned, integer and float give the float, and two different float types give `double`.

Explicit casts are written by applying a type: `[T](x)`, `[&T](p)`. Explicit casts additionally allow pointer↔integer and pointer↔pointer, and report "pointer to … conversion loses precision" when the integer is too small.

### Text

There is no string type. Strings are `rawstring` (NUL-terminated `&int8`); the docs say "We may eventually add a special string type." String processing is either C library calls or Lua at compile time (`[ "hello".."world" ]`).

---

## 3. Pointers, arrays, vectors

```lua
var a : int = 1
var pa : &int = &a
@pa = 4
var b = @pa

C = terralib.includec("stdlib.h")
terra doit()
    var a = [&int](C.malloc(sizeof(int) * 2))
    @a,@(a+1) = 1,2
end
```

**(real, `docs/getting-started.md`)** `&T` is a pointer type and `&x` an address; `@p` dereferences; `p[i]` is `@(p + i)`; `p.f` auto-dereferences. Pointer arithmetic is C's. Pointers can carry an LLVM address space (`terralib.types.pointer(T, addrspace)`, experimental), used for GPU memory spaces.

| Former | Example | Notes |
| --- | --- | --- |
| Array | `int[4]`, `array(1,2,3,4)`, `arrayof(int,3,4.5,4)` | Fixed size, 0-based; arrays convert implicitly to a pointer to their element type |
| Vector | `vector(float,4)`, `vector(1,2,3,4)` | "an abstraction of the SIMD instructions"; element-wise operators, scalars broadcast |
| Function pointer | `{int,int} -> int` | Assignable from Terra functions |

**(real)**

```lua
terra saxpy(a :float,  X : vector(float,3), Y : vector(float,3),)
    return a*X + Y
end
```

---

## 4. Structs, unions, tuples

Structs are nominal: "each call to `struct` creates a unique type since we use a nominative type system". Unions exist only inside structs. **(real, `docs/getting-started.md`)**

```lua
struct Complex { real : float; imag : float; }

struct MyStruct {
    a : int; --unique memory
    union {
        b : double;  --memory for b and c overlap
        c : int;
    }
}
```

There is no tag on a union: reading the wrong member is reinterpretation, unchecked.

Tuples are structural and interned: "Unlike normal structs, each call to `tuple` with the same arguments will return the same type." Anonymous structs (`{ a = 3.0, b = 3 }`) convert to a named struct with matching fields; a tuple converts positionally. **(real)**

```lua
var a = { 1,2,3,4 } --has type tuple(int,int,int,int)
var c = Complex { 3,4 }
var c = Complex { real = 3, imag = 1 }
```

The compiler's struct-cast rule refuses a source with more fields than the target ("structural cast invalid, source has … fields but target has only …") and a field the target lacks ("structural cast invalid, result structure has no key …"). Comparing two structs with `==` is rejected ("cannot compare aggregate type"), unless an `__eq` property is defined.

### Incomplete types and recursion

A struct can be declared before it is defined; pointers to it work, values do not until it is complete. "A type will become _complete_ when it needs to be fully specified … At this point a full definition for the type must be available" (`docs/api.md`). Mutually recursive structs need back-to-back definitions or a forward declaration. Using an undefined one reports `attempting to use type … before it is defined.` (real string, `terralib.lua`).

---

## 5. Unions, sums and literals: absent

| Feature | Terra |
| --- | --- |
| Tagged sum types / ADTs | None. Build with a struct holding a tag and a `union` |
| Enums | None: "doesn't exist, replicate it with meta-programming" (a Lua table of `int` constants) |
| Literal / singleton types | None |
| Pattern matching | None; `switch` over integral constants (experimental) |
| Option / nullable distinction | None; `nil` converts to any pointer type |

The C++ guide's enum recipe **(real, `docs/_terraforcpp.txt`)**:

```lua
local function Enum(...)
    local t = { type = int }
    for i,name in ipairs({...}) do
         -- make 0-based to match C++
        t[name] = i - 1
    end
    return t
end
weekend = Enum("SAT","SUN")
terra f() : weekend.type
    return weekend.SAT
end
```

A tagged union with exhaustiveness checking could be built as an exotype with a `__for`-style or `match` macro; no such library is in the repository (`lib/std.t` has only `Object` and `Vector`).

---

## 6. Functions, methods, overloading, operators

Functions are monomorphic and statically typed; return types are inferred unless a function is recursive or referenced before its definition. Mutual recursion needs a declaration (`terra isodd :: uint32 -> bool`) or adjacent definitions.

### Methods are a static table lookup

`obj:m(args)` desugars at type-checking time to `T.methods.m(obj, args)` where `T` is the static type of `obj`, inserting one `&` if the method takes `&T`, or one `@` if `obj` is a pointer. **(real, `docs/getting-started.md`)**

```lua
struct Complex { real : double, imag : double }
terra Complex:add(rhs : Complex) : Complex
    return {self.real + rhs.real, self.imag + rhs.imag}
end

terra doit()
    var a : Complex, b : Complex = {1,1}, {2,1}
    var c = a:add(b)
    var ptra = &a
    var d = ptra:add(b) --also works
end
```

There is no dynamic dispatch, inheritance or interface in the language. "Terra provides the _mechanisms_ for creating systems like these, and leaves it up to the user to choose" (getting-started); class systems are exotype libraries ([metaprogramming §5](metaprogramming.md#5-exotypes-types-whose-layout-and-behaviour-are-computed)).

### Overloading is a separate object

Since 2016 a Terra function has exactly one definition; overloading is explicit. **(real, `docs/api.md`)**

```lua
local addone = terralib.overloadedfunction("addone",
              { terra(a : int) return a + 1 end,
                terra(a : double) return a + 1 end })
addone:adddefinition(terra(a : float) return a + 1 end)
```

Resolution tries each definition with speculative casts; failures are "call to overloaded function does not apply to any arguments" or "… is ambiguous. can apply to …". Overloaded functions "cannot be called directly from Lua."

### Operators

Operators on structs come from `__add`, `__eq`, `__apply` etc., each a Terra function or macro ([metaprogramming §5](metaprogramming.md#the-properties)). `terralib.select(c, a, b)` is a non-short-circuiting conditional expression (C's `?:` with both arms evaluated).

---

## 7. Generics, traits, type classes: in Lua

There is no type parameter, constraint or instance resolution in the object language. The three jobs are done by Lua:

| Job | Mechanism | Example |
| --- | --- | --- |
| Generic type | Memoized Lua function returning a struct | `Vector = terralib.memoize(function(T) … end)` |
| Generic function | Lua function returning a Terra function, or a macro inspecting `:gettype()` | `makePowN(N)`, `printnum` |
| Constraint ("T has `print`") | None declared; a missing method is a type error at the instantiation | `Array(Tree)` calling `print` |
| Instance selection | `__getmethod`, `__cast`, `__methodmissing` written in Lua | class-system libraries |

(analysis) This is C++ templates without concepts, with a better template language: errors arrive at instantiation with a Lua stack trace through the generator, not at the definition of the generic.

---

## 8. Dependent and refinement types

None. A type cannot mention a run-time value, and there is no predicate on types. What Terra offers instead is *compile-time* dependence: since types are computed by Lua, a type can depend on any value known while generating (a vector width chosen by an auto-tuner, a schema read from a file). Nothing proves anything about the generated code.

---

## 9. Ownership and linearity

None in the type system. Pointers alias freely; nothing tracks lifetimes, uniqueness or moves. The open RAII pull request (#689, "RAII-V3", open since 2025-06, last updated 2026-08-16) adds compiler-called `__init`, `__dtor`, `__copy` and `__move` methods and describes an ownership model "akin to Rust's single-ownership principle", but its own text lists the checks that would make it sound (initialization tracking, `const&`) as "planned" ([memory §6](memory.md#6-linearity-affinity-uniqueness-in-the-types)).

---

## 10. Soundness and known holes

Terra's type system says what the bits are, not that the program is safe. The SNAPL paper is explicit that Terra's semantics are "analogous to C"; the exotypes paper: "exotypes are implemented in Terra, a language that allows unsafe type casts, making it possible for programs with poorly written exotypes to crash."

| Hole | Example |
| --- | --- |
| Implicit narrowing and float→int | `var a : int8 = 300` (§2) |
| Pointer casts | `[&T](p)` from any pointer or integer |
| Untagged unions | Read `c` after writing `b` |
| Null, dangling, out-of-bounds pointers | No checks: "There are no run time checks for arrays out of bounds, invalid pointers, etc." (`_terraforcpp.txt`, quoting the C++ reference) |
| Uninitialized variables | `var b : double` is "undefined until it is assigned" |
| Undefined order of evaluation | "Precedence does not affect order of evaluation, which is undefined" (same source) |
| `nil` to any pointer | `typemeet` lets `nil` join with any pointer type |
| Lua-allocated memory referenced from Terra | A `terralib.new` object "will be garbage collected if it is no longer reachable from Lua"; Terra pointers to it can dangle |
| Generated code | A generator can emit any of the above |

Arithmetic overflow and division by zero follow LLVM semantics for the chosen operations (not specified in Terra's docs; unverified whether signed overflow is emitted with `nsw`, which would make it undefined behaviour).

## Scorecard

| Feature | Terra |
| --- | --- |
| Records | Nominal structs, unions inside, tuples, anonymous structs that convert |
| Sums and pattern matching | None |
| Literal and union types | None |
| Generics | None in the object language; Lua functions + memoization |
| Type classes | None; exotype properties are the extension point |
| Dependent types, refinements | None; compile-time computed types only |
| Ownership, linearity | None (RAII proposal open) |
| Soundness | C-level: unsafe casts, implicit narrowing, unchecked memory |

## Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| Keep the object language monomorphic and move all type abstraction to a stage | Tiny, predictable compiler; zero-cost specialization by construction | Generic code is unchecked until instantiated |
| Strict `bool`, everything else C-like | Removes truthiness bugs cheaply | Leaves narrowing and pointer casts |
| Implicit lossy numeric conversions | Convenient for generated numeric code | Silent truncation; contradicts the exact-number requirement in [design §1.1](../../design.md#11-javascripts-value-model) |
| Interned structural tuples beside nominal structs | Generators can build compatible anonymous records | Two record notions |
| Unions only inside structs, no tags | Matches C layout | No safe sums |

## Sources

- `docs/getting-started.md` (types, operators, pointers, arrays, vectors, structs, tuples, methods), `docs/api.md` (types, overloaded functions, conversions), `docs/_terraforcpp.txt` (enums, const, references, casts, evaluation order), `CHANGES.md` (2016: single-definition functions, symbols need types), `src/terralib.lua` (`Type` ASDL, `insertcast`, `insertexplicitcast`, `structcast`, `typemeet`, error strings), `lib/std.t`. All in the Terra repository at commit 97e1791, read 2026-12-20; published at https://terralang.org/getting-started.html and https://terralang.org/api.html.
- PLDI 2014 §9 (unsafe casts) and SNAPL 2015 §2 (semantics analogous to C), `docs/*.pdf` in the same repository.
- RAII pull request: https://github.com/terralang/terra/pull/689 and its design document `docs/raii.md` on the contributor's `raii-v3-refac` branch (read 2026-12-20).
