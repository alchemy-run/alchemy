//! Writes `prelude/`, the library as the engine runs it, from `ports/` and `effect` itself.
//!
//! A file of `ports/` is a module of `effect` in the TypeScript the engine runs. What of
//! it this repository wrote is written there. What is `effect`'s own code, word for word,
//! is not: a line `//= export map` stands where the function goes, and it is taken here
//! from the `effect` that is installed, so none of the library is kept in this repository.
//!
//! `ports/effect.lock` names the one version the ports were written from. Another version
//! is refused: a function may have changed, and each has to be read again
//! (`pnpm --filter @alchemy.run/domain ports`).
//!
//! A file of `contracts/` says what some functions of a module do, written for the prover:
//! plain functions over plain values, with no more steps than what they mean. Each one takes
//! the place of the port's function of the same name, so the search and the prover run the
//! same definition. A contract imports what it uses from `effect/<Module>`, which is the
//! library itself where Node runs it (a test holds each contract to effect there), and the
//! module of the prelude here.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

/// The mark the library leaves on a call a bundler may drop.
const PURE: &str = "/*#__PURE__*/";

/// Where the installed `effect` keeps its code: named by `EFFECT_DIST`, or found beside a
/// package of this repository that depends on it.
fn dist(manifest: &Path) -> PathBuf {
    if let Ok(named) = std::env::var("EFFECT_DIST") {
        return PathBuf::from(named);
    }
    let mut at = manifest.to_path_buf();
    loop {
        for beside in [
            "packages/domain/node_modules/effect/dist",
            "node_modules/effect/dist",
        ] {
            if at.join(beside).is_dir() {
                return at.join(beside);
            }
        }
        if !at.pop() {
            panic!(
                "effect is not installed: the engine carries its code, taken from the package. \
                 Run `pnpm install` at the root of the repository, or name the `dist` directory \
                 of effect in EFFECT_DIST"
            );
        }
    }
}

/// The name a line declares at the start of a file's line, and whether it exports it.
fn declares(line: &str) -> Option<(bool, &str)> {
    let (exported, rest) = match line.strip_prefix("export ") {
        Some(rest) => (true, rest),
        None => (false, line),
    };
    let rest = ["const ", "function ", "let ", "class "]
        .iter()
        .find_map(|word| rest.strip_prefix(word))?;
    let end = rest
        .find(|letter: char| !(letter.is_alphanumeric() || letter == '_' || letter == '$'))
        .unwrap_or(rest.len());
    (end > 0).then_some((exported, &rest[..end]))
}

/// A name without the `_` a word of the language is written with, before or after it.
fn plain(name: &str) -> &str {
    name.strip_prefix('_').or(name.strip_suffix('_')).unwrap_or(name)
}

/// Each thing a file of `effect` declares, by the name its module gives it: the lines that
/// declare it, up to what is declared or explained next.
fn declared(source: &str) -> HashMap<String, Vec<&str>> {
    // `export { void_ as void }`: what a name is given to the module's users as.
    let mut given: HashMap<&str, &str> = HashMap::new();
    let mut exporting = false;
    for line in source.lines() {
        if line.starts_with("export {") {
            exporting = true;
        }
        let within = exporting;
        if line.contains('}') {
            exporting = false;
        }
        if !within {
            continue;
        }
        let words: Vec<&str> = line
            .split(|letter: char| !(letter.is_alphanumeric() || letter == '_' || letter == '$'))
            .filter(|word| !word.is_empty())
            .collect();
        for at in 1..words.len().saturating_sub(1) {
            if words[at] == "as" {
                given.insert(words[at - 1], words[at + 1]);
            }
        }
    }
    let lines: Vec<&str> = source.lines().collect();
    let starts_another = |line: &str| {
        [
            "export ",
            "const ",
            "function ",
            "class ",
            "let ",
            "/**",
            "import ",
        ]
        .iter()
        .any(|word| line.starts_with(word))
    };
    let mut out = HashMap::new();
    let mut at = 0;
    while at < lines.len() {
        let Some((_, local)) = declares(lines[at]) else {
            at += 1;
            continue;
        };
        // It ends before what is declared or explained next. The library's files are
        // written by a program: nothing but a declaration starts a line with one of these.
        let mut end = at + 1;
        while end < lines.len() && !starts_another(lines[end]) {
            end += 1;
        }
        let name = given.get(local).copied().unwrap_or(plain(local));
        out.insert(name.to_string(), lines[at..end].to_vec());
        at = end;
    }
    out
}

/// A contract as the prelude takes it: its text, with what it imports from `effect/<Module>`
/// taken from the module of the prelude, and the names it exports.
fn contracted(text: &str, own: &str) -> (String, Vec<String>) {
    let mut out = String::with_capacity(text.len());
    let mut names = Vec::new();
    for line in text.lines() {
        if let Some((true, name)) = declares(line) {
            names.push(plain(name).to_string());
        }
        let line = match line.find("from \"effect/") {
            Some(at) if line.starts_with("import ") => {
                let rest = &line[at + "from \"effect/".len()..];
                let module = rest.split('"').next().unwrap_or("");
                // What the contract takes from the module it is merged into is there already.
                if module == own {
                    continue;
                }
                format!("{}from \"./{module}.ts\";", &line[..at])
            }
            _ => line.to_string(),
        };
        out.push_str(&line);
        out.push('\n');
    }
    (out, names)
}

fn main() {
    let manifest = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").expect("cargo names the crate"));
    let ports = manifest.join("ports");
    let prelude = manifest.join("prelude");
    let dist = dist(&manifest);
    println!("cargo:rerun-if-changed=ports");
    println!("cargo:rerun-if-changed=contracts");
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-env-changed=EFFECT_DIST");
    let package = dist.parent().expect("dist is in a package").join("package.json");
    println!("cargo:rerun-if-changed={}", package.display());

    // The one version the ports were written from.
    let lock = fs::read_to_string(ports.join("effect.lock")).expect("ports/effect.lock");
    let wanted = lock.lines().next().unwrap_or("").trim();
    let installed = fs::read_to_string(&package).unwrap_or_default();
    let found = installed
        .split("\"version\"")
        .nth(1)
        .and_then(|rest| rest.split('"').nth(1))
        .unwrap_or("?");
    assert!(
        found == wanted,
        "the ports are written from effect {wanted}, and {} holds effect {found}: after an \
         upgrade, read again what `pnpm --filter @alchemy.run/domain ports --check` names, \
         and write the new version in crates/symbolic/ports/effect.lock",
        dist.display()
    );

    fs::create_dir_all(&prelude).expect("prelude/");
    let mut files: Vec<PathBuf> = fs::read_dir(&ports)
        .expect("ports/")
        .filter_map(|entry| entry.ok().map(|entry| entry.path()))
        .filter(|path| path.extension().is_some_and(|extension| extension == "ts"))
        .collect();
    files.sort();
    // Every function a contract writes, for the prover: it runs only these on what it
    // knows in part.
    let mut written_by_contracts: Vec<(String, String)> = Vec::new();
    for file in files {
        let module = file
            .file_stem()
            .and_then(|stem| stem.to_str())
            .expect("a module's name");
        let port = fs::read_to_string(&file).expect("a port");
        // What a contract says a function does takes the place of the port's own.
        let contract = fs::read_to_string(manifest.join("contracts").join(format!("{module}.ts")))
            .map(|text| contracted(&text, module))
            .unwrap_or_default();
        let replaced: std::collections::HashSet<&str> = contract.1.iter().map(String::as_str).collect();
        written_by_contracts.extend(contract.1.iter().map(|name| (module.to_string(), name.clone())));
        let theirs = fs::read_to_string(dist.join(format!("{module}.js"))).unwrap_or_default();
        let theirs = declared(&theirs);
        let mut out = String::with_capacity(port.len() * 2);
        let mut skipping = false;
        for line in port.lines() {
            // A function the contract writes: the port's lines for it are left out.
            if let Some((exported, name)) = declares(line) {
                skipping = exported && replaced.contains(plain(name));
            } else if line.starts_with("//= ") || line.starts_with("import ") || line.starts_with("//") {
                skipping = false;
            }
            if skipping {
                continue;
            }
            let Some(wanted) = line.strip_prefix("//= ") else {
                out.push_str(line);
                out.push('\n');
                continue;
            };
            let (exported, local) = match wanted.strip_prefix("export ") {
                Some(local) => (true, local.trim()),
                None => (false, wanted.trim()),
            };
            if exported && replaced.contains(plain(local.trim())) {
                continue;
            }
            let Some(lines) = theirs.get(plain(local)) else {
                panic!("ports/{module}.ts asks for `{local}`, which effect/{module} does not declare");
            };
            // The first line declares it under the name the port gives it.
            let (_, named) = declares(lines[0]).expect("a declaration");
            let first = lines[0].strip_prefix("export ").unwrap_or(lines[0]);
            if exported {
                out.push_str("export ");
            }
            // What the library writes for whoever bundles it says nothing to the engine.
            out.push_str(&first.replacen(named, local, 1).replace(PURE, ""));
            out.push('\n');
            for line in &lines[1..] {
                out.push_str(&line.replace(PURE, ""));
                out.push('\n');
            }
        }
        if !contract.0.is_empty() {
            for line in contract.0.lines() {
                // An import the port already makes is made once.
                if line.starts_with("import ") && port.lines().any(|held| held == line) {
                    continue;
                }
                out.push_str(line);
                out.push('\n');
            }
        }
        // Written only where it changed: what reads it is not built again for nothing.
        let to = prelude.join(format!("{module}.ts"));
        if fs::read_to_string(&to).ok().as_deref() != Some(&out) {
            fs::write(&to, out).expect("a file of the prelude");
        }
    }
    let out = PathBuf::from(std::env::var("OUT_DIR").expect("cargo names OUT_DIR"));
    let listed: String = written_by_contracts
        .iter()
        .map(|(module, name)| format!("    (\"{module}\", \"{name}\"),\n"))
        .collect();
    let written = format!(
        "/// Every function a contract writes, by module and name.\npub const CONTRACTED: &[(&str, &str)] = &[\n{listed}];\n"
    );
    let to = out.join("contracted.rs");
    if fs::read_to_string(&to).ok().as_deref() != Some(&written) {
        fs::write(&to, written).expect("the list of contracts");
    }
}
