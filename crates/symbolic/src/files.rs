//! The files a model is declared across, and what a name in one stands for in another.
//!
//! What the model's files declare is one namespace to the engine: a name is a class of the
//! model, a function or a value, wherever it was written. Two files can declare one name each
//! for itself, and then the second is held under a name of its own here, which every place
//! that means it is lowered to. A package the model imports is read the same way, and only as
//! far as the model reaches into it.
use crate::ir::Names;
use crate::lower::{self, Declares, Imported, Links, Module, Parsed, Taken};
use rustc_hash::{FxHashMap, FxHashSet};
use serde_json::Value as Json;
use std::path::{Path, PathBuf};

/// One thing a file declares: the file by its place, and the name it has there.
type Thing = (usize, String);

struct File {
    path: PathBuf,
    parsed: Parsed,
    declares: Declares,
    /// It is a package's, and not one of the model's own.
    package: bool,
}

struct Files<'a> {
    all: Vec<File>,
    /// Where each file that was looked for is: nothing for one that is not read.
    known: FxHashMap<PathBuf, Option<usize>>,
    conditions: &'a [String],
}

/// Whether the engine knows what a module holds by itself: the library, and what declares a
/// model. Their code is never read, and neither is what the language's runtime gives.
fn built_in(from: &str) -> bool {
    let of = |name: &str| from == name || from.strip_prefix(name).is_some_and(|rest| rest.starts_with('/'));
    of("effect")
        || of("alchemy")
        || from.starts_with("@effect/")
        || from.starts_with("@alchemy.run/")
        || from.starts_with("node:")
}

/// Whether a file is one of code, by its name.
fn code(path: &Path) -> bool {
    let name = path.file_name().map(|name| name.to_string_lossy().to_string());
    let name = name.unwrap_or_default();
    !name.contains(".d.")
        && [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]
            .iter()
            .any(|end| name.ends_with(end))
}

/// The file a path names: itself, or what it is short for.
fn at(base: PathBuf) -> Option<PathBuf> {
    let with = |end: &str| {
        let mut path = base.clone().into_os_string();
        path.push(end);
        PathBuf::from(path)
    };
    [base.clone(), with(".ts"), with(".tsx"), base.join("index.ts")]
        .into_iter()
        .find(|path| path.is_file())
        .and_then(|path| path.canonicalize().ok())
}

/// The path a target of `exports` names under the conditions the code runs with: the first
/// that applies, in the order the package wrote them.
fn target(of: &Json, conditions: &[String], star: Option<&str>) -> Option<String> {
    match of {
        Json::String(path) => Some(match star {
            Some(star) => path.replace('*', star),
            None => path.clone(),
        }),
        Json::Array(all) => all.iter().find_map(|one| target(one, conditions, star)),
        Json::Object(all) => all
            .iter()
            .filter(|(condition, _)| conditions.contains(condition))
            .find_map(|(_, inner)| target(inner, conditions, star)),
        _ => None,
    }
}

/// The file a specifier of a package names, from the file that imports it, as Node finds it: in
/// the nearest `node_modules` that has the package, through its `exports`.
fn packaged(by: &Path, from: &str, conditions: &[String]) -> Option<PathBuf> {
    let parts: Vec<&str> = from.split('/').collect();
    let count = if from.starts_with('@') { 2 } else { 1 };
    if parts.len() < count || parts[..count].iter().any(|part| part.is_empty()) {
        return None;
    }
    let name = parts[..count].join("/");
    let (dir, manifest) = by
        .ancestors()
        .skip(1)
        .filter(|dir| dir.file_name().is_none_or(|name| name != "node_modules"))
        .find_map(|dir| {
            let dir = dir.join("node_modules").join(&name);
            let text = std::fs::read_to_string(dir.join("package.json")).ok()?;
            Some((dir, serde_json::from_str::<Json>(&text).ok()?))
        })?;
    let wanted = match parts[count..].join("/") {
        rest if rest.is_empty() => ".".to_string(),
        rest => format!("./{rest}"),
    };
    let path = match &manifest["exports"] {
        Json::Null if wanted == "." => {
            let main = manifest["module"].as_str().or(manifest["main"].as_str());
            main.unwrap_or("index.js").to_string()
        }
        Json::Null => wanted,
        // The paths it gives, or what the package itself is under each condition.
        Json::Object(paths) if paths.keys().all(|key| key.starts_with('.')) => {
            match paths.get(&wanted).filter(|_| !wanted.contains('*')) {
                Some(of) => target(of, conditions, None)?,
                None => paths
                    .iter()
                    .filter_map(|(key, of)| {
                        let (before, after) = key.split_once('*')?;
                        let star = wanted.strip_prefix(before)?.strip_suffix(after)?;
                        (wanted.len() >= key.len()).then_some((before.len(), star, of))
                    })
                    .max_by_key(|(length, ..)| *length)
                    .and_then(|(_, star, of)| target(of, conditions, Some(star)))?,
            }
        }
        of if wanted == "." => target(of, conditions, None)?,
        _ => return None,
    };
    at(dir.join(path))
}

impl Files<'_> {
    /// The file a specifier names, read: nothing where it is one the engine does not read.
    fn open(&mut self, by: usize, from: &str) -> Result<Option<usize>, String> {
        let file = &self.all[by];
        let relative = from.starts_with('.');
        let package = file.package || !relative;
        let path = if relative {
            at(file.path.parent().unwrap_or(Path::new(".")).join(from))
        } else if built_in(from) {
            None
        } else {
            packaged(&file.path, from, self.conditions)
        };
        let Some(path) = path.filter(|path| code(path)) else {
            return Ok(None);
        };
        if let Some(known) = self.known.get(&path) {
            return Ok(*known);
        }
        let read = std::fs::read_to_string(&path).map_err(|error| error.to_string());
        let parsed = read.and_then(|source| lower::parse(source, &path.to_string_lossy()));
        let parsed = match parsed {
            Ok(parsed) => parsed,
            // A model's own file that does not parse is a mistake in it. A package's is one
            // written in what is not read, which matters only where the model calls it.
            Err(_) if package => {
                self.known.insert(path, None);
                return Ok(None);
            }
            Err(error) => return Err(error),
        };
        Ok(Some(self.hold(path, parsed, package)))
    }

    fn hold(&mut self, path: PathBuf, parsed: Parsed, package: bool) -> usize {
        let place = self.all.len();
        self.known.insert(path.clone(), Some(place));
        self.all.push(File {
            declares: lower::declares(&parsed),
            path,
            parsed,
            package,
        });
        place
    }

    /// What a name a file exports stands for: what it, or a file it exports from, declares.
    fn exported(
        &mut self,
        file: usize,
        name: &str,
        seen: &mut FxHashSet<Thing>,
    ) -> Result<Option<Thing>, String> {
        if !seen.insert((file, name.to_string())) {
            return Ok(None);
        }
        let again = (self.all[file].declares.again.iter()).find(|(as_, ..)| as_ == name);
        match again.cloned() {
            Some((_, None, Taken::Named(of))) => return self.local(file, &of, seen),
            Some((_, Some(from), Taken::Named(of))) => {
                return match self.open(file, &from)? {
                    Some(other) => self.exported(other, &of, seen),
                    None => Ok(None),
                };
            }
            // A file under a name of another: what is read of it is not followed.
            Some(_) => return Ok(None),
            None => {}
        }
        if self.all[file].declares.has(name) {
            return Ok(Some((file, name.to_string())));
        }
        for from in self.all[file].declares.stars.clone() {
            if let Some(other) = self.open(file, &from)?
                && let Some(found) = self.exported(other, name, seen)?
            {
                return Ok(Some(found));
            }
        }
        Ok(None)
    }

    /// What a name stands for in a file, where nothing in it hides that.
    fn local(
        &mut self,
        file: usize,
        name: &str,
        seen: &mut FxHashSet<Thing>,
    ) -> Result<Option<Thing>, String> {
        if self.all[file].declares.has(name) {
            return Ok(Some((file, name.to_string())));
        }
        let taken = (self.all[file].declares.imports.iter()).find(|(local, ..)| local == name);
        match taken.cloned() {
            Some((_, from, Taken::Named(of))) => match self.open(file, &from)? {
                Some(other) => self.exported(other, &of, seen),
                None => Ok(None),
            },
            _ => Ok(None),
        }
    }

    /// Every name a file exports.
    fn exports(&mut self, file: usize, seen: &mut FxHashSet<usize>) -> Result<Vec<String>, String> {
        if !seen.insert(file) {
            return Ok(Vec::new());
        }
        let declares = &self.all[file].declares;
        let mut names: Vec<String> = declares.classes.iter().chain(&declares.consts).cloned().collect();
        names.extend(declares.again.iter().map(|(name, ..)| name.clone()));
        for from in declares.stars.clone() {
            if let Some(other) = self.open(file, &from)? {
                names.extend(self.exports(other, seen)?);
            }
        }
        Ok(names)
    }
}

/// Every file a model is declared across, lowered into one module.
pub fn load(source: &str, conditions: &[String], names: &mut Names) -> Result<Module, String> {
    let text = std::fs::read_to_string(source).map_err(|error| format!("{source}: {error}"))?;
    let path = PathBuf::from(source);
    let path = path.canonicalize().unwrap_or(path);
    let mut files = Files {
        all: Vec::new(),
        known: FxHashMap::default(),
        conditions,
    };
    files.hold(path, lower::parse(text, source)?, false);
    // The model's own files are read whole: each may declare a part of the model.
    let mut waiting: Vec<(usize, String)> = Vec::new();
    let mut next = 0;
    loop {
        while next < files.all.len() {
            if !files.all[next].package {
                let from = files.all[next].declares.reads.iter();
                waiting.extend(
                    from.filter(|from| from.starts_with('.'))
                        .map(|from| (next, from.clone())),
                );
            }
            next += 1;
        }
        let Some((by, from)) = waiting.pop() else { break };
        files.open(by, &from)?;
    }
    let own = files.all.len();

    // How far the model reaches into the packages it imports, from what its files take of them.
    let mut wanted: FxHashSet<Thing> = FxHashSet::default();
    let mut reach: Vec<Thing> = Vec::new();
    for file in 0..own {
        for (_, from, taken) in files.all[file].declares.imports.clone() {
            let Some(other) = files.open(file, &from)? else {
                continue;
            };
            let names = match taken {
                Taken::Named(name) => vec![name],
                Taken::Whole => files.exports(other, &mut Default::default())?,
            };
            for name in names {
                reach.extend(files.exported(other, &name, &mut Default::default())?);
            }
        }
        // What a file of the model passes on is there under its name for the others.
        for (name, ..) in files.all[file].declares.again.clone() {
            reach.extend(files.exported(file, &name, &mut Default::default())?);
        }
    }
    while let Some(thing) = reach.pop() {
        if !files.all[thing.0].package || !wanted.insert(thing.clone()) {
            continue;
        }
        for name in lower::reads_of(&files.all[thing.0].parsed, &thing.1) {
            reach.extend(files.local(thing.0, &name, &mut Default::default())?);
        }
    }

    // Who has each name: a class has its own, then what the library has under one, and then
    // the first file to declare it. Anything else is held under a name no code writes.
    let mut has: FxHashMap<String, String> = FxHashMap::default();
    let declared = |file: usize| format!("{file}");
    let holds = |files: &Files, file: usize, name: &String| {
        !files.all[file].package || wanted.contains(&(file, name.clone()))
    };
    for (file, one) in files.all.iter().enumerate() {
        for name in one
            .declares
            .classes
            .iter()
            .filter(|name| holds(&files, file, name))
        {
            has.entry(name.clone()).or_insert_with(|| declared(file));
        }
    }
    let used: Vec<bool> = (0..files.all.len())
        .map(|file| !files.all[file].package || wanted.iter().any(|(of, _)| *of == file))
        .collect();
    for (_, one) in files.all.iter().enumerate().filter(|(file, _)| used[*file]) {
        for (name, of) in &one.declares.library {
            has.entry(name.clone()).or_insert_with(|| of.clone());
        }
    }
    for (file, one) in files.all.iter().enumerate() {
        for name in one
            .declares
            .consts
            .iter()
            .filter(|name| holds(&files, file, name))
        {
            has.entry(name.clone()).or_insert_with(|| declared(file));
        }
    }
    let shown = |files: &Files, file: usize| {
        let name = files.all[file].path.file_name();
        name.map(|name| name.to_string_lossy().to_string())
            .unwrap_or_default()
    };
    let held = |files: &Files, thing: &Thing| match has.get(&thing.1) {
        Some(by) if *by != declared(thing.0) => {
            format!("{} of {}#{}", thing.1, shown(files, thing.0), thing.0)
        }
        _ => thing.1.clone(),
    };
    // One that is not found is not what another file declares under the same name.
    let missing = |name: &str, from: &str| match has.contains_key(name) {
        true => format!("{name} of {from}"),
        false => name.to_string(),
    };

    let mut whole: Option<Module> = None;
    for file in 0..files.all.len() {
        if !used[file] {
            continue;
        }
        let mut links = Links::default();
        let declares = files.all[file].declares.clone();
        for name in &declares.consts {
            let as_ = held(&files, &(file, name.clone()));
            if as_ != *name {
                links.own.insert(name.clone(), as_);
            }
        }
        for (name, of) in &declares.library {
            if has.get(name).is_some_and(|by| by != of) {
                links
                    .own
                    .insert(name.clone(), format!("{name} of {}#{file}", shown(&files, file)));
            }
        }
        for (local, from, taken) in &declares.imports {
            if declares.library.iter().any(|(name, _)| name == local)
                || built_in(from) && !from.starts_with("node:")
            {
                continue;
            }
            let other = files.open(file, from)?;
            match (taken, other) {
                (Taken::Named(name), Some(other)) => {
                    let as_ = match files.exported(other, name, &mut Default::default())? {
                        Some(thing) => held(&files, &thing),
                        None => missing(name, from),
                    };
                    if as_ != *local {
                        links.imported.insert(local.clone(), Imported::Renamed(as_));
                    }
                }
                (Taken::Whole, Some(other)) => {
                    let mut members = FxHashMap::default();
                    for name in files.exports(other, &mut Default::default())? {
                        if let Some(thing) = files.exported(other, &name, &mut Default::default())? {
                            members.insert(name, held(&files, &thing));
                        }
                    }
                    let taken = has.keys().filter(|name| !members.contains_key(*name));
                    let taken: Vec<String> = taken.cloned().collect();
                    members.extend(taken.into_iter().map(|name| (name.clone(), missing(&name, from))));
                    links.imported.insert(local.clone(), Imported::Namespace(members));
                }
                (_, None) => {
                    let as_ = missing(local, from);
                    if as_ != *local {
                        links.imported.insert(local.clone(), Imported::Renamed(as_));
                    }
                }
            }
        }
        if files.all[file].package {
            let mine = wanted.iter().filter(|(of, _)| *of == file);
            links.only = Some(mine.map(|(_, name)| name.clone()).collect());
        }
        let place = whole.as_ref().map_or(0, |module| module.files.len()) as u32;
        let mut module = lower::module(&files.all[file].parsed, place, links, names)?;
        // What the engine gives a handler goes by what the model's own code reads: a package's
        // that reads something else of it is stopped there.
        if files.all[file].package {
            module.versioned = false;
        }
        match whole.as_mut() {
            None => {
                module.files.push(shown(&files, file));
                whole = Some(module);
            }
            Some(whole) => {
                whole.files.push(shown(&files, file));
                whole.absorb(module);
            }
        }
    }
    whole.ok_or_else(|| format!("{source} is not read"))
}
