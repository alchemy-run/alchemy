//! What a schema's own check says of a value the engine knows whole.
//!
//! A check is code of the model's schema: a pattern, `isMultipleOf`, a filter the model
//! wrote. The engine says what it can of one to the solver, and asks the schema itself of
//! a value it knows: one line on standard output, `{"ask":{"check":…,"value":…}}`, and one
//! line back on standard input, `true`, `false`, or anything else where the schema could
//! not say. What was asked is not asked again.

use crate::ir::{Names, Value, written};
use rustc_hash::FxHashMap;
use std::io::{BufRead, Write};
use std::sync::Mutex;

/// What each check said of each value, by the check's name and the value as written.
type Said = FxHashMap<(String, String), Option<bool>>;

static SAID: Mutex<Option<Said>> = Mutex::new(None);

/// Whether the check lets the value through: nothing where the value holds something that
/// is no data, or nobody answers.
pub fn passes(check: &str, value: &Value, names: &Names) -> Option<bool> {
    let written = data(value, names)?.to_string();
    let key = (check.to_string(), written);
    // Held while asking: the engine runs on every core, and one question is on the line
    // at a time.
    let mut said = SAID.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let said = said.get_or_insert_with(FxHashMap::default);
    if let Some(known) = said.get(&key) {
        return *known;
    }
    let answer = ask(check, &key.1);
    said.insert(key, answer);
    answer
}

fn ask(check: &str, value: &str) -> Option<bool> {
    let question = format!(
        "{{\"ask\":{{\"check\":{},\"value\":{value}}}}}",
        serde_json::Value::String(check.to_string())
    );
    {
        let mut out = std::io::stdout().lock();
        writeln!(out, "{question}").ok()?;
        out.flush().ok()?;
    }
    let mut line = String::new();
    // Nothing more to read: whatever started it answers no questions.
    if std::io::stdin().lock().read_line(&mut line).ok()? == 0 {
        return None;
    }
    match line.trim() {
        "true" => Some(true),
        "false" => Some(false),
        _ => None,
    }
}

/// The value as the schema is handed it: `undefined` and a number JSON has no way to write
/// are named, and nothing is written where it holds a function or the library.
fn data(value: &Value, names: &Names) -> Option<serde_json::Value> {
    Some(match value {
        Value::Undef => serde_json::json!({ "$undefined": true }),
        Value::Null => serde_json::Value::Null,
        Value::Bool(held) => serde_json::Value::Bool(*held),
        Value::Num(held) if held.is_finite() => serde_json::Number::from_f64(*held)?.into(),
        Value::Num(held) => serde_json::json!({ "$number": written(*held) }),
        Value::Str(held) => serde_json::Value::String(held.to_string()),
        Value::Arr(items) => serde_json::Value::Array(
            items
                .iter()
                .map(|item| data(item, names))
                .collect::<Option<_>>()?,
        ),
        Value::Obj(obj) => serde_json::Value::Object(
            obj.fields
                .iter()
                .map(|(name, held)| Some((names.text(*name).to_string(), data(held, names)?)))
                .collect::<Option<_>>()?,
        ),
        Value::Fn(_) | Value::Lib(_) => return None,
    })
}
