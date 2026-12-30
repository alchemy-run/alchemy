//! The library, written in the TypeScript the engine runs.
//!
//! Most of `effect` a handler calls is plain code over values: `Array.zip`, `Option.map`,
//! `Order.mapInput`. Each such function is lowered and run as a model's own functions are.
//! What is `effect`'s own code is taken from the `effect` that is installed when the engine
//! is built, and what had to be written otherwise is in `ports/<Module>.ts`: `build.rs`
//! writes `prelude/<Module>.ts` of the two, which is what is read here and is not kept in
//! the repository. What that TypeScript cannot say (what kind of value something is, a list
//! put in order) is asked of `Internal`, which the engine answers itself (`native.rs`).
//!
//! A name a file exports is a row of the support table: nothing here runs without a case
//! that holds it to the real library (`packages/domain/test/NativeSupport.test.ts`).

/// Each module of the library the prelude writes, with its source.
pub const MODULES: &[(&str, &str)] = &[
    ("Function", include_str!("../prelude/Function.ts")),
    ("Reducer", include_str!("../prelude/Reducer.ts")),
    ("Combiner", include_str!("../prelude/Combiner.ts")),
    ("doNotation", include_str!("../prelude/doNotation.ts")),
    ("Predicate", include_str!("../prelude/Predicate.ts")),
    ("Boolean", include_str!("../prelude/Boolean.ts")),
    ("Number", include_str!("../prelude/Number.ts")),
    ("Ordering", include_str!("../prelude/Ordering.ts")),
    ("Order", include_str!("../prelude/Order.ts")),
    ("Equivalence", include_str!("../prelude/Equivalence.ts")),
    ("Equal", include_str!("../prelude/Equal.ts")),
    ("Option", include_str!("../prelude/Option.ts")),
    ("Result", include_str!("../prelude/Result.ts")),
    ("Array", include_str!("../prelude/Array.ts")),
    ("Record", include_str!("../prelude/Record.ts")),
    ("Struct", include_str!("../prelude/Struct.ts")),
    ("Tuple", include_str!("../prelude/Tuple.ts")),
    ("UndefinedOr", include_str!("../prelude/UndefinedOr.ts")),
    ("String", include_str!("../prelude/String.ts")),
    ("Filter", include_str!("../prelude/Filter.ts")),
    ("Match", include_str!("../prelude/Match.ts")),
    ("Data", include_str!("../prelude/Data.ts")),
    ("taggedEnum", include_str!("../prelude/taggedEnum.ts")),
    ("Brand", include_str!("../prelude/Brand.ts")),
    ("BigInt", include_str!("../prelude/BigInt.ts")),
    ("BigDecimal", include_str!("../prelude/BigDecimal.ts")),
    ("Rational", include_str!("../prelude/Rational.ts")),
    ("Duration", include_str!("../prelude/Duration.ts")),
    ("Iterable", include_str!("../prelude/Iterable.ts")),
    ("Cause", include_str!("../prelude/Cause.ts")),
    ("Exit", include_str!("../prelude/Exit.ts")),
    ("Redacted", include_str!("../prelude/Redacted.ts")),
    ("Chunk", include_str!("../prelude/Chunk.ts")),
    ("HashMap", include_str!("../prelude/HashMap.ts")),
    ("HashSet", include_str!("../prelude/HashSet.ts")),
    ("Trie", include_str!("../prelude/Trie.ts")),
    ("Graph", include_str!("../prelude/Graph.ts")),
    ("Context", include_str!("../prelude/Context.ts")),
    ("Effect", include_str!("../prelude/Effect.ts")),
    ("DateTime", include_str!("../prelude/DateTime.ts")),
    ("SchemaGetter", include_str!("../prelude/SchemaGetter.ts")),
    (
        "SchemaTransformation",
        include_str!("../prelude/SchemaTransformation.ts"),
    ),
];

/// Whether a module of the prelude is one the library gives code to call: one whose name
/// is not written with a capital is the library's own.
pub fn public(module: &str) -> bool {
    module.starts_with(|first: char| first.is_ascii_uppercase())
}

/// The names a module of the prelude exports. One that is a word of the language is
/// written with a `_` after it: `null_` is `null`.
pub fn exports(source: &str) -> impl Iterator<Item = &str> {
    source
        .lines()
        .filter_map(|line| {
            line.strip_prefix("export const ")
                .or(line.strip_prefix("export function "))
        })
        .filter_map(|rest| {
            rest.split(|letter: char| !(letter.is_alphanumeric() || letter == '_' || letter == '$'))
                .next()
        })
        .map(exported)
}

/// The name the library gives what a file of the prelude declares.
pub fn exported(name: &str) -> &str {
    name.strip_suffix('_').unwrap_or(name)
}

include!(concat!(env!("OUT_DIR"), "/contracted.rs"));

/// Whether a contract writes this function of the library: what the prover may run on
/// what it knows only in part.
pub fn contracted(module: &str, member: &str) -> bool {
    CONTRACTED
        .iter()
        .any(|(of, name)| *of == module && *name == member)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_file_of_the_prelude_is_read_whole() {
        for (module, source) in MODULES {
            let names = crate::ir::Names::default();
            let lowered = crate::lower::prelude(source, module, 1, &names).expect(module);
            let unread: Vec<String> = lowered.unread.iter().map(|unread| unread.to_string()).collect();
            assert_eq!(unread, Vec::<String>::new(), "{module}");
        }
    }

    #[test]
    fn nothing_is_exported_twice() {
        let mut seen = std::collections::BTreeSet::new();
        for row in crate::support::rows() {
            assert!(
                seen.insert((row.kind, row.name)),
                "{} {} twice",
                row.kind,
                row.name
            );
        }
    }
}
