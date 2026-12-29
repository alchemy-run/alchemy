//! What the engine runs, and what it refuses: one table.
//!
//! The reader and the evaluator ask it before they run anything. A form with no row here, or
//! with a row that says it is refused, is reported as code that was not run: nothing is run
//! by a default. `symbolic --support` prints the table, and the tests hold every row to
//! what the real code does (`packages/domain/test/NativeSupport.test.ts`).

/// One thing a model's code can be written with.
pub struct Row {
    /// What kind of thing: `syntax`, `literal`, `binary`, `logical`, `unary`, `method`,
    /// `library`.
    pub kind: &'static str,
    pub name: &'static str,
    /// Run as JavaScript runs it, or refused and reported.
    pub runs: bool,
    /// What it is, in a few words: for a row that is refused, what to write instead, after
    /// a colon where there is something.
    pub what: &'static str,
}

impl Row {
    /// What to write in place of something refused: what its row says after the colon.
    pub fn instead(&self) -> Option<&'static str> {
        if self.runs {
            return None;
        }
        self.what.split_once(": ").map(|(_, instead)| instead)
    }
}

/// What to write in place of something the engine refuses, where its row says.
pub fn instead(kind: &str, name: &str) -> Option<&'static str> {
    ROWS.iter()
        .find(|row| row.kind == kind && row.name == name)
        .and_then(Row::instead)
}

const fn runs(kind: &'static str, name: &'static str, what: &'static str) -> Row {
    Row {
        kind,
        name,
        runs: true,
        what,
    }
}

const fn refused(kind: &'static str, name: &'static str, what: &'static str) -> Row {
    Row {
        kind,
        name,
        runs: false,
        what,
    }
}

pub const ROWS: &[Row] = &[
    // Expressions.
    runs("syntax", "ArrayExpression", "[a, ...b]"),
    runs("syntax", "ArrowFunctionExpression", "(a) => b"),
    runs("syntax", "FunctionExpression", "function (a) { return b }"),
    runs("syntax", "BinaryExpression", "a + b: see the operators"),
    runs("syntax", "LogicalExpression", "a && b: see the operators"),
    runs("syntax", "UnaryExpression", "!a: see the operators"),
    runs("syntax", "CallExpression", "f(a)"),
    runs("syntax", "ChainExpression", "a?.b, a?.[b], a?.(b)"),
    runs("syntax", "ConditionalExpression", "a ? b : c"),
    runs("syntax", "Identifier", "a name"),
    runs("syntax", "Literal", "see the literals"),
    runs("syntax", "MemberExpression", "a.b, a[b]"),
    runs(
        "syntax",
        "NewExpression",
        "new Event(fields), of a class the model declares",
    ),
    runs("syntax", "ObjectExpression", "{ a, b: c, [d]: e, ...f }"),
    runs("syntax", "ParenthesizedExpression", "(a)"),
    runs("syntax", "TemplateLiteral", "`a${b}`"),
    runs("syntax", "YieldExpression", "yield* effect, in Effect.gen"),
    runs("syntax", "TSAsExpression", "a as T"),
    runs("syntax", "TSSatisfiesExpression", "a satisfies T"),
    runs("syntax", "TSNonNullExpression", "a!"),
    runs("syntax", "TSTypeAssertion", "<T>a"),
    runs(
        "syntax",
        "AssignmentExpression",
        "a = b, a += b, as a statement: of a name the function declares, that no function inside reads",
    ),
    runs("syntax", "UpdateExpression", "a++, a--, as a statement: the same"),
    refused("syntax", "AwaitExpression", "await: yield an effect"),
    refused(
        "syntax",
        "SequenceExpression",
        "a, b: write each as a statement of its own",
    ),
    refused(
        "syntax",
        "TaggedTemplateExpression",
        "tag`a`: call the function, tag(a)",
    ),
    refused(
        "syntax",
        "ThisExpression",
        "this: name what is read, as an argument",
    ),
    refused("syntax", "Super", "super: call a function by its name"),
    refused(
        "syntax",
        "ClassExpression",
        "class {}: declare it at the top of the file",
    ),
    refused(
        "syntax",
        "ImportExpression",
        "import(a): import it at the top of the file",
    ),
    refused(
        "syntax",
        "MetaProperty",
        "import.meta: read it where the command is sent, and send what it says",
    ),
    refused("syntax", "TSInstantiationExpression", "f<T>: call it, f<T>(a)"),
    // Statements.
    runs("syntax", "BlockStatement", "{ ... }"),
    runs("syntax", "BreakStatement", "break, with no label"),
    runs("syntax", "EmptyStatement", ";"),
    runs("syntax", "ExpressionStatement", "a;"),
    runs("syntax", "ForOfStatement", "for (const a of list)"),
    runs("syntax", "IfStatement", "if (a) b; else c"),
    runs("syntax", "ReturnStatement", "return a"),
    runs("syntax", "SwitchStatement", "switch (a) { case b: }"),
    runs("syntax", "VariableDeclaration", "const a = b"),
    runs("syntax", "ContinueStatement", "continue, with no label"),
    runs("syntax", "ForStatement", "for (let a = 0; a < b; a++)"),
    refused("syntax", "ForInStatement", "for (a in b): loop over Object.keys"),
    runs("syntax", "WhileStatement", "while (a)"),
    runs("syntax", "DoWhileStatement", "do {} while (a)"),
    refused(
        "syntax",
        "LabeledStatement",
        "a label: put the inner loop in a function, and return from it",
    ),
    refused("syntax", "ThrowStatement", "throw: fail with a rejection"),
    refused("syntax", "TryStatement", "try: catch a rejection of an effect"),
    refused(
        "syntax",
        "FunctionDeclaration",
        "function a() {}, inside a function: write const a = () =>",
    ),
    refused(
        "syntax",
        "ClassDeclaration",
        "class A {}, inside a function: declare it at the top of the file",
    ),
    refused("syntax", "DebuggerStatement", "debugger: take it out"),
    // Patterns: what a name is given.
    runs("syntax", "ObjectPattern", "const { a, b: c, ...rest } = d"),
    runs("syntax", "ArrayPattern", "const [a, , b, ...rest] = c"),
    runs("syntax", "RestElement", "...rest, in a pattern"),
    runs(
        "syntax",
        "SpreadElement",
        "...a, in a list, an object or the arguments of a call",
    ),
    runs(
        "syntax",
        "AssignmentPattern",
        "a = 1 in a pattern: what it takes where none is given",
    ),
    // Literals.
    runs("literal", "string", "\"a\""),
    runs("literal", "number", "1.5"),
    runs("literal", "boolean", "true"),
    runs("literal", "null", "null"),
    runs("literal", "undefined", "undefined"),
    runs("literal", "bigint", "1n: a whole number of any size"),
    runs(
        "literal",
        "regex",
        "/a+/g: a regular expression, matched as JavaScript matches one. Not the v and d flags, \\p{…}, or one that remembers where it left off",
    ),
    // Operators.
    runs(
        "binary",
        "===",
        "the same, as JavaScript says: 0 is -0, and NaN is not itself",
    ),
    runs("binary", "!==", "not the same"),
    runs(
        "binary",
        "<",
        "before: numbers, or text by its halves of sixteen bits",
    ),
    runs("binary", "<=", "before or the same"),
    runs("binary", ">", "after"),
    runs("binary", ">=", "after or the same"),
    runs("binary", "+", "adds numbers, and joins where either side is text"),
    runs("binary", "-", "takes away"),
    runs("binary", "*", "multiplies"),
    runs("binary", "/", "divides"),
    runs("binary", "%", "the remainder, with the sign of what is divided"),
    runs("binary", "== null", "nothing: null or undefined"),
    runs("binary", "!= null", "not nothing"),
    refused(
        "binary",
        "==",
        "between two things that are not nothing: write ===",
    ),
    refused(
        "binary",
        "!=",
        "between two things that are not nothing: write !==",
    ),
    refused(
        "binary",
        "**",
        "a power of numbers, where whole numbers of any size have one: multiply it out, a * a",
    ),
    refused(
        "binary",
        "&",
        "bits: keep each flag in a field of its own, a boolean",
    ),
    refused(
        "binary",
        "|",
        "bits: keep each flag in a field of its own, a boolean",
    ),
    refused(
        "binary",
        "^",
        "bits: keep each flag in a field of its own, a boolean",
    ),
    refused(
        "binary",
        "<<",
        "bits: keep each flag in a field of its own, a boolean",
    ),
    refused(
        "binary",
        ">>",
        "bits: keep each flag in a field of its own, a boolean",
    ),
    refused(
        "binary",
        ">>>",
        "bits: keep each flag in a field of its own, a boolean",
    ),
    refused(
        "binary",
        "in",
        "a in b: read the field and compare it with undefined",
    ),
    refused("binary", "instanceof", "a instanceof B: compare its _tag"),
    runs("logical", "&&", "the first that is false, or the last"),
    runs("logical", "||", "the first that is true, or the last"),
    runs("logical", "??", "the first that is not nothing"),
    runs("unary", "!", "not"),
    runs("unary", "-", "the number, negated"),
    runs("unary", "+", "the number"),
    runs("unary", "void", "undefined"),
    runs("unary", "typeof", "typeof a: what kind of value it is"),
    refused("unary", "delete", "delete a.b: make an object without it"),
    refused(
        "unary",
        "~",
        "bits: keep each flag in a field of its own, a boolean",
    ),
    // What a list is asked.
    runs("method", "map", "list.map((item, at) => ...)"),
    runs("method", "filter", "list.filter((item, at) => ...)"),
    runs("method", "flatMap", "list.flatMap((item, at) => ...)"),
    runs("method", "every", "list.every((item, at) => ...)"),
    runs("method", "some", "list.some((item, at) => ...)"),
    runs("method", "find", "list.find((item, at) => ...)"),
    runs("method", "reduce", "list.reduce((sum, item, at) => ..., from)"),
    runs("method", "includes", "list.includes(item)"),
    runs("method", "concat", "list.concat(other)"),
    runs("method", "slice", "list.slice(from, to)"),
    runs("method", "length", "list.length, text.length"),
    runs("method", "findIndex", "list.findIndex((item, at) => ...)"),
    runs("method", "findLast", "list.findLast((item, at) => ...)"),
    runs("method", "findLastIndex", "list.findLastIndex((item, at) => ...)"),
    runs("method", "at", "list.at(place), text.at(place)"),
    runs(
        "method",
        "indexOf",
        "list.indexOf(item), text.indexOf(other, from)",
    ),
    runs("method", "join", "list.join(between)"),
    // What a text is asked.
    runs("method", "startsWith", "text.startsWith(other)"),
    runs("method", "endsWith", "text.endsWith(other)"),
    runs("method", "text.includes", "text.includes(other)"),
    runs("method", "trim", "text.trim(), text.trimStart(), text.trimEnd()"),
    runs("method", "toLowerCase", "text.toLowerCase()"),
    runs("method", "toUpperCase", "text.toUpperCase()"),
    runs("method", "split", "text.split(by), by a text"),
    runs("method", "text.slice", "text.slice(from, to)"),
    runs("method", "substring", "text.substring(from, to)"),
    runs("method", "lastIndexOf", "text.lastIndexOf(other, from)"),
    runs("method", "charAt", "text.charAt(place)"),
    runs("method", "charCodeAt", "text.charCodeAt(place)"),
    runs("method", "codePointAt", "text.codePointAt(place)"),
    runs("method", "padStart", "text.padStart(length, with)"),
    runs("method", "padEnd", "text.padEnd(length, with)"),
    runs("method", "repeat", "text.repeat(times)"),
    runs("method", "replace", "text.replace(other, with), of a text"),
    runs("method", "replaceAll", "text.replaceAll(other, with), of a text"),
    runs("method", "text.concat", "text.concat(other)"),
    // The library.
    runs("library", "Math.abs", ""),
    runs("library", "Math.floor", ""),
    runs("library", "Math.ceil", ""),
    runs("library", "Math.round", "a half rounds up"),
    runs("library", "Math.trunc", ""),
    runs("library", "Math.max", ""),
    runs("library", "Math.min", ""),
    runs("library", "Object.keys", ""),
    runs("library", "Object.values", ""),
    runs("library", "Object.entries", ""),
    runs("library", "Option.fromNullOr", ""),
    runs("library", "Option.fromUndefinedOr", ""),
    runs("library", "Exit.isSuccess", ""),
    runs("library", "Exit.isFailure", ""),
    runs("library", "Effect.gen", ""),
    runs("library", "Effect.fn", ""),
    runs("library", "Effect.fnUntraced", ""),
    runs("library", "Effect.succeed", ""),
    runs("library", "Effect.fail", ""),
    runs(
        "library",
        "Effect.die",
        "an effect that dies: only what asks how it ended sees the defect",
    ),
    runs("library", "Effect.exit", "how an effect ended, as an Exit"),
    runs("library", "Effect.sync", ""),
    runs("library", "Effect.all", ""),
    runs("library", "Effect.forEach", ""),
    runs("library", "Effect.sleep", ""),
    runs("library", "Effect.map", ""),
    runs("library", "Effect.flatMap", ""),
    runs("library", "Effect.andThen", ""),
    runs("library", "Effect.tap", ""),
    runs("library", "Effect.as", ""),
    runs("library", "Effect.asVoid", ""),
    runs("library", "Effect.result", ""),
    runs("library", "Effect.orDie", ""),
    runs("library", "Effect.ignore", ""),
    runs("library", "Effect.catchTag", ""),
    runs("library", "Effect.mapError", ""),
    runs("library", "Effect.fromResult", ""),
    runs("library", "Effect.catch", ""),
    runs("library", "Effect.orElseSucceed", ""),
    runs("library", "Effect.filterOrFail", ""),
    runs("library", "Effect.provideService", ""),
    runs("library", "Effect.void", ""),
    runs(
        "library",
        "Effect.annotateCurrentSpan",
        "what only a trace sees changes nothing a rule reads",
    ),
    runs(
        "library",
        "Effect.log",
        "what only a log sees changes nothing a rule reads",
    ),
    runs("library", "Effect.logInfo", ""),
    runs("library", "Effect.logDebug", ""),
    runs("library", "Effect.logWarning", ""),
    runs("library", "Effect.logError", ""),
    runs("library", "DurableClock.sleep", ""),
    runs("library", "DurableDeferred.make", ""),
    runs("library", "DurableDeferred.await", ""),
    runs("library", "Workflow.addFinalizer", ""),
    runs("library", "Activity.make", ""),
    runs("library", "Stream.make", ""),
    runs("library", "Stream.fromIterable", ""),
    runs("library", "Stream.filter", ""),
    runs("library", "Stream.map", ""),
    runs("library", "Stream.runHead", ""),
    runs("library", "Stream.runCollect", ""),
    runs("library", "Stream.runDrain", ""),
    runs("library", "Optic.id", ""),
    runs("library", "Optic.makeIso", ""),
    runs("library", "Optic.makeLens", ""),
    runs("library", "Optic.makePrism", ""),
    runs("library", "Optic.makeOptional", ""),
    runs("library", "Optic.fromChecks", "checks of numbers, and guards"),
    runs("library", "Optic.entries", ""),
    runs("library", "Optic.some", ""),
    runs("library", "Optic.none", ""),
    runs("library", "Optic.success", ""),
    runs("library", "Optic.failure", ""),
    runs("library", "Optic.get", ""),
    runs("library", "Optic.getResult", ""),
    runs("library", "Optic.set", ""),
    runs("library", "Optic.replace", ""),
    runs("library", "Optic.replaceResult", ""),
    runs("library", "Optic.modify", ""),
    runs("library", "Optic.getAll", ""),
    runs("library", "Optic.modifyAll", ""),
    runs("library", "Data.Class", "class A extends Data.Class<Fields> {}"),
    runs(
        "library",
        "Data.TaggedClass",
        "class A extends Data.TaggedClass(tag)<Fields> {}",
    ),
    runs("library", "Data.Error", "class A extends Data.Error<Fields> {}"),
    runs(
        "library",
        "Data.TaggedError",
        "class A extends Data.TaggedError(tag)<Fields> {}",
    ),
    runs("library", "Domain.Relation", ""),
    runs("library", "Domain.Vault", ""),
    runs("library", "Domain.*", "what declares a part of the model"),
    runs("library", "Layer.*", "what builds a part of the model"),
    runs(
        "library",
        "Schema.*",
        "a schema: what it makes is the value it is given, with what it gives each field left out",
    ),
    runs(
        "library",
        "Schema.is",
        "of a schema read whole: the ones here, and checks of numbers",
    ),
    runs("library", "Schema.isSchema", ""),
    runs("library", "Schema.isGreaterThanBigDecimal", ""),
    runs("library", "Schema.isGreaterThanOrEqualToBigDecimal", ""),
    runs("library", "Schema.isLessThanBigDecimal", ""),
    runs("library", "Schema.isLessThanOrEqualToBigDecimal", ""),
    runs("library", "Schema.isBetweenBigDecimal", ""),
    runs("library", "Schema.isPropertyNames", ""),
    runs("library", "Schema.isUniqueKey", ""),
    runs("library", "Schema.RationalFromString", ""),
    runs(
        "library",
        "Schema.DurationFromString",
        "read: what it writes back is not followed",
    ),
    runs(
        "library",
        "Schema.StringFromBase64",
        "of a text shorter than 128 letters, with no line break",
    ),
    runs(
        "library",
        "Schema.StringFromBase64Url",
        "of a text shorter than 128 letters, with no line break",
    ),
    runs("library", "Schema.StringFromHex", ""),
    runs("library", "Schema.StringFromUriComponent", ""),
    runs(
        "library",
        "Schema.UnknownFromJsonString",
        "of no key the language puts first, nor a nought with a sign",
    ),
    runs(
        "library",
        "Schema.fromJsonString",
        "of no key the language puts first, nor a nought with a sign",
    ),
    runs(
        "library",
        "Schema.withDecodingDefault",
        "of a default an effect succeeds with",
    ),
    runs(
        "library",
        "Schema.withDecodingDefaultKey",
        "of a default an effect succeeds with",
    ),
    runs(
        "library",
        "Schema.withDecodingDefaultType",
        "of a default an effect succeeds with",
    ),
    runs(
        "library",
        "Schema.withDecodingDefaultTypeKey",
        "of a default an effect succeeds with",
    ),
    runs("library", "Schema.Opaque", ""),
    runs("library", "Schema.DateTimeZoned", ""),
    runs("library", "Schema.TimeZone", ""),
    runs("library", "Schema.TimeZoneOffset", ""),
    runs("library", "Schema.Symbol", ""),
    runs("library", "Schema.decode", "with a transformation of functions"),
    runs("library", "Schema.encode", "with a transformation of functions"),
    runs("library", "Schema.BooleanLiterals", ""),
    runs("library", "Schema.ArrayEnsure", ""),
    runs("library", "Schema.check", ""),
    runs("library", "Schema.makeFilterGroup", ""),
    runs("library", "Schema.fieldsAssign", ""),
    runs("library", "Schema.Duration", ""),
    runs("library", "Schema.DurationFromMillis", ""),
    runs("library", "Schema.DurationFromNanos", ""),
    runs("library", "Schema.Chunk", ""),
    runs("library", "Schema.HashSet", ""),
    runs("library", "Schema.HashMap", ""),
    runs("library", "Schema.BigDecimal", ""),
    runs("library", "Schema.BigDecimalFromString", ""),
    runs("library", "Schema.DateTimeUtc", ""),
    runs("library", "Schema.DateTimeUtcFromMillis", ""),
    runs("library", "Schema.Rational", ""),
    runs("library", "Schema.Redacted", ""),
    runs("library", "Schema.RedactedFromValue", ""),
    runs("library", "Schema.refine", ""),
    runs("library", "Schema.makeFilter", ""),
    runs("library", "Schema.isMultipleOf", "of whole numbers"),
    runs("library", "Schema.isUnique", ""),
    runs("library", "Schema.UniqueArray", ""),
    runs("library", "Schema.suspend", ""),
    runs(
        "library",
        "Schema.decodeTo",
        "with the schema alone, or a transformation of functions",
    ),
    runs(
        "library",
        "Schema.encodeTo",
        "with the schema alone, or a transformation of functions",
    ),
    runs("library", "Schema.PropertyKey", ""),
    runs(
        "library",
        "Schema.OptionFromNullishOr",
        "written back as undefined",
    ),
    runs(
        "library",
        "Schema.OptionFromOptionalKey",
        "as a field of a struct",
    ),
    runs("library", "Schema.OptionFromOptional", "as a field of a struct"),
    runs(
        "library",
        "Schema.OptionFromOptionalNullOr",
        "as a field of a struct",
    ),
    runs("library", "Schema.Result", ""),
    runs("library", "Schema.isGreaterThanBigInt", ""),
    runs("library", "Schema.isGreaterThanOrEqualToBigInt", ""),
    runs("library", "Schema.isLessThanBigInt", ""),
    runs("library", "Schema.isLessThanOrEqualToBigInt", ""),
    runs("library", "Schema.isBetweenBigInt", ""),
    runs("library", "Schema.tagDefaultOmit", "as a field of a struct"),
    runs("library", "Schema.tag", ""),
    runs("library", "Schema.required", ""),
    runs("library", "Schema.revealCodec", ""),
    runs("library", "Schema.revealBottom", ""),
    runs(
        "library",
        "Schema.Class",
        "class A extends Schema.Class<A>(id)(fields) {}",
    ),
    runs(
        "library",
        "Schema.TaggedClass",
        "class A extends Schema.TaggedClass<A>()(tag, fields) {}",
    ),
    runs(
        "library",
        "Schema.toIso",
        "of a class, and of a schema read whole",
    ),
    runs("library", "Schema.StringForLiteralAutocomplete", ""),
    runs("library", "Schema.TrueLiterals", ""),
    runs("library", "Schema.FalseLiterals", ""),
    runs("library", "Schema.isMinCodePoints", ""),
    runs("library", "Schema.isMaxCodePoints", ""),
    runs("library", "Schema.isBetweenCodePoints", ""),
    runs("library", "Schema.isUUID", ""),
    runs("library", "Schema.isGUID", ""),
    runs("library", "Schema.isULID", ""),
    runs("library", "Schema.isAscii", ""),
    runs("library", "Schema.isBase64", ""),
    runs("library", "Schema.isBase64Url", ""),
    runs("library", "Schema.isStringFinite", ""),
    runs("library", "Schema.isStringBigInt", ""),
    runs("library", "Schema.brand", ""),
    runs("library", "Schema.annotate", ""),
    runs("library", "Schema.annotateKey", ""),
    runs("library", "Schema.annotateEncoded", ""),
    runs("library", "Schema.readonlyKey", ""),
    runs("library", "Schema.requiredKey", ""),
    runs("library", "Schema.decodeExit", ""),
    runs("library", "Schema.decodeUnknownExit", ""),
    runs("library", "Schema.encodeExit", ""),
    runs("library", "Schema.encodeUnknownExit", ""),
    runs("library", "Schema.decodeEffect", ""),
    runs("library", "Schema.decodeUnknownEffect", ""),
    runs("library", "Schema.encodeEffect", ""),
    runs("library", "Schema.encodeUnknownEffect", ""),
    runs("library", "Schema.NumberFromString", ""),
    runs("library", "Schema.FiniteFromString", ""),
    runs(
        "library",
        "Schema.Trim",
        "of a text that ends in ASCII once its blanks are off",
    ),
    runs("library", "Schema.BooleanFromBit", ""),
    runs("library", "Schema.BigIntFromString", ""),
    runs("library", "Schema.Option", ""),
    runs("library", "Schema.OptionFromNullOr", ""),
    runs("library", "Schema.OptionFromUndefinedOr", ""),
    runs("library", "Schema.Void", ""),
    runs("library", "Schema.Never", ""),
    runs("library", "Schema.ObjectKeyword", ""),
    runs("library", "Schema.BigInt", ""),
    runs("library", "Schema.Json", ""),
    runs("library", "Schema.MutableJson", ""),
    runs("library", "Schema.JsonObject", ""),
    runs("library", "Schema.Enum", ""),
    runs("library", "Schema.mutable", ""),
    runs("library", "Schema.mutableKey", ""),
    runs(
        "library",
        "Schema.toType",
        "of a schema that changes nothing of what it takes",
    ),
    runs(
        "library",
        "Schema.toEncoded",
        "of a schema that changes nothing of what it takes",
    ),
    runs("library", "Schema.TupleWithRest", "with one kind of thing after"),
    runs(
        "library",
        "Schema.StructWithRest",
        "with one record of any text keys",
    ),
    runs("library", "Schema.isPattern", ""),
    runs("library", "Schema.isMinProperties", ""),
    runs("library", "Schema.isMaxProperties", ""),
    runs("library", "Schema.isBetweenProperties", ""),
    runs("library", "Schema.NonEmptyString", ""),
    runs("library", "Schema.Char", ""),
    runs("library", "Schema.Trimmed", "of a text that ends in ASCII"),
    runs("library", "Schema.Unknown", ""),
    runs("library", "Schema.Any", ""),
    runs("library", "Schema.Tuple", ""),
    runs("library", "Schema.Record", "of any text keys"),
    runs("library", "Schema.NonEmptyArray", ""),
    runs("library", "Schema.optionalKey", ""),
    runs("library", "Schema.TaggedUnion", ""),
    runs("library", "Schema.isMinLength", ""),
    runs("library", "Schema.isMaxLength", ""),
    runs("library", "Schema.isBetweenLength", ""),
    runs("library", "Schema.isNonEmpty", ""),
    runs("library", "Schema.isStartingWith", ""),
    runs("library", "Schema.isEndingWith", ""),
    runs("library", "Schema.isIncluding", ""),
    runs("library", "Schema.isTrimmed", "of a text that ends in ASCII"),
    runs("library", "Schema.isLowercased", "of ASCII"),
    runs("library", "Schema.isUppercased", "of ASCII"),
    runs(
        "library",
        "Schema.isCapitalized",
        "of a text that starts in ASCII",
    ),
    runs(
        "library",
        "Schema.isUncapitalized",
        "of a text that starts in ASCII",
    ),
    runs("library", "Schema.Natural", ""),
    runs("library", "Schema.Port", ""),
    runs("library", "Schema.UndefinedOr", ""),
    runs("library", "Schema.NullishOr", ""),
    runs("library", "Schema.optional", ""),
    runs("library", "Schema.isBetween", ""),
    runs("library", "Schema.isInt", ""),
    runs("library", "Schema.isFinite", ""),
    runs("library", "Schema.isInt32", ""),
    runs("library", "Schema.isUint32", ""),
    runs(
        "library",
        "Schema.decodeOption",
        "of a schema read whole, and a value it takes",
    ),
    runs(
        "library",
        "Schema.decodeResult",
        "of a schema read whole, and a value it takes",
    ),
    runs(
        "library",
        "Schema.decodeSync",
        "of a schema read whole, and a value it takes",
    ),
    runs(
        "library",
        "Schema.decodeUnknownOption",
        "of a schema read whole, and a value it takes",
    ),
    runs(
        "library",
        "Schema.decodeUnknownResult",
        "of a schema read whole, and a value it takes",
    ),
    runs(
        "library",
        "Schema.decodeUnknownSync",
        "of a schema read whole, and a value it takes",
    ),
    runs(
        "library",
        "Schema.encodeOption",
        "of a schema read whole, and a value it takes",
    ),
    runs(
        "library",
        "Schema.encodeResult",
        "of a schema read whole, and a value it takes",
    ),
    runs(
        "library",
        "Schema.encodeSync",
        "of a schema read whole, and a value it takes",
    ),
    runs(
        "library",
        "Schema.encodeUnknownOption",
        "of a schema read whole, and a value it takes",
    ),
    runs(
        "library",
        "Schema.encodeUnknownResult",
        "of a schema read whole, and a value it takes",
    ),
    runs(
        "library",
        "Schema.encodeUnknownSync",
        "of a schema read whole, and a value it takes",
    ),
    runs("library", "Schema.isSchemaError", ""),
    runs("library", "Schema.String", ""),
    runs("library", "Schema.Number", ""),
    runs("library", "Schema.Boolean", ""),
    runs("library", "Schema.Null", ""),
    runs("library", "Schema.Undefined", ""),
    runs("library", "Schema.Finite", ""),
    runs("library", "Schema.Int", ""),
    runs("library", "Schema.Literal", ""),
    runs("library", "Schema.Literals", ""),
    runs("library", "Schema.NullOr", ""),
    runs("library", "Schema.Union", ""),
    runs("library", "Schema.Array", ""),
    runs("library", "Schema.Struct", ""),
    runs("library", "Schema.TaggedStruct", ""),
    runs("library", "Schema.isGreaterThan", ""),
    runs("library", "Schema.isGreaterThanOrEqualTo", ""),
    runs("library", "Schema.isLessThan", ""),
    runs("library", "Schema.isLessThanOrEqualTo", ""),
];

/// Every row: the ones written here, and one for each function the prelude writes.
pub fn rows() -> &'static [Row] {
    static ALL: std::sync::OnceLock<Vec<Row>> = std::sync::OnceLock::new();
    ALL.get_or_init(|| {
        let mut all: Vec<Row> = ROWS
            .iter()
            .map(|row| Row {
                kind: row.kind,
                name: row.name,
                runs: row.runs,
                what: row.what,
            })
            .collect();
        for (module, source) in crate::prelude::MODULES {
            if !crate::prelude::public(module) {
                continue;
            }
            for name in crate::prelude::exports(source) {
                let name: &'static str = Box::leak(format!("{module}.{name}").into_boxed_str());
                all.push(runs("library", name, ""));
            }
        }
        all
    })
}

/// Whether a form of this kind and name is run.
pub fn row(kind: &str, name: &str) -> Option<&'static Row> {
    ROWS.iter().find(|row| row.kind == kind && row.name == name)
}

/// Whether the reader lowers a form: it has a row, and the row says it is run.
pub fn runs_form(kind: &str, name: &str) -> bool {
    row(kind, name).is_some_and(|row| row.runs)
}

/// The table, as the tests and the docs read it.
pub fn json() -> serde_json::Value {
    serde_json::Value::Array(
        rows()
            .iter()
            .map(|row| {
                serde_json::json!({
                    "kind": row.kind,
                    "name": row.name,
                    "runs": row.runs,
                    "what": row.what,
                    "instead": row.instead(),
                })
            })
            .collect(),
    )
}

/// What the engine runs of a module of the library, by its name: what is there to write in
/// place of a member it does not run.
pub fn others(module: &str) -> Vec<&'static str> {
    let mut all: Vec<&'static str> = rows()
        .iter()
        .filter(|row| row.kind == "library" && row.runs)
        .filter_map(|row| row.name.split_once('.'))
        .filter(|(of, member)| *of == module && *member != "*")
        .map(|(_, member)| member)
        .collect();
    all.sort_unstable();
    all.dedup();
    all
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Whoever wrote what the engine refuses is told what to write.
    #[test]
    fn every_form_refused_says_what_to_write() {
        let silent: Vec<&str> = ROWS
            .iter()
            .filter(|row| !row.runs && row.instead().is_none())
            .map(|row| row.name)
            .collect();
        assert_eq!(silent, Vec::<&str>::new());
    }
}
