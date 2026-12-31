#![allow(dead_code)]
#[macro_use]
#[path = "../../src-tauri/src/app_error.rs"]
mod app_error;
mod actions;
#[path = "../../src-tauri/src/branches.rs"]
mod branches;
#[path = "../../src-tauri/src/files.rs"]
mod files;
mod journal;
mod linked;
#[path = "../../src-tauri/src/reword.rs"]
mod reword;
mod sequence;
#[path = "../../src-tauri/src/sequencer.rs"]
mod sequencer;
#[path = "../../src-tauri/src/squash.rs"]
mod squash;
#[path = "../../src-tauri/src/undo.rs"]
mod undo;
#[path = "../../src-tauri/src/worktrees.rs"]
mod worktrees;
// Remote writes use sync::network and never the desktop credential helper.
mod credentials {
    pub use crate::activity::output;
}
mod push {
    use std::{path::Path, process::Command};
    pub fn non_interactive<'a>(_p: &Path, cmd: &'a mut Command) -> Result<&'a mut Command, String> {
        if cfg!(test) {
            Ok(cmd.env("GIT_TERMINAL_PROMPT", "0"))
        } else {
            Err("请在远程操作中确认推送".into())
        }
    }
}
#[path = "../../src-tauri/src/conflicts.rs"]
mod conflicts;
#[path = "../../src-tauri/src/file_history.rs"]
mod file_history;
#[path = "../../src-tauri/src/file_view.rs"]
mod file_view;

#[path = "../../src-tauri/src/activity.rs"]
mod activity;
#[path = "../../src-tauri/src/commit.rs"]
mod commit;
#[path = "../../src-tauri/src/commit_details.rs"]
mod commit_details;
mod compose;
#[path = "../../src-tauri/src/diagnostics.rs"]
mod diagnostics;
#[path = "../../src-tauri/src/diff.rs"]
mod diff;
#[path = "../../src-tauri/src/history.rs"]
mod history;
#[path = "../../src-tauri/src/hunks.rs"]
mod hunks;
#[path = "../../src-tauri/src/ignore.rs"]
mod ignore;
#[path = "../../src-tauri/src/init.rs"]
mod init;
#[path = "../../src-tauri/src/repository.rs"]
mod repository;
#[path = "../../src-tauri/src/restore.rs"]
mod restore;
#[path = "../../src-tauri/src/staging.rs"]
mod staging;
#[path = "../../src-tauri/src/stash.rs"]
mod stash;
mod sync;
#[cfg(test)]
#[path = "../../src-tauri/src/test_support.rs"]
mod test_support;
#[path = "../../src-tauri/src/worktree.rs"]
mod worktree;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{env, io::Read, path::Path};

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct Request {
    op: String,
    folder: String,
    workspace_root: String,
    original: Option<String>,
    journal: Option<String>,
    direction: String,
    step: u64,
    depth: i32,
    lease: String,
    prune: bool,
    auto_stash: bool,
    remote: String,
    url: String,
    username: String,
    token: String,
    ssh_key: String,
    fingerprint: String,
    recursive: bool,
    branch: String,
    target: String,
    track: bool,
    force: bool,
    confirm: bool,
    skip_hooks: bool,
    proxy: String,
    limit: usize,
    show_tags: bool,
    index: usize,
    selected_lines: Option<Vec<usize>>,
    expected_patch: String,
    ignore_whitespace: bool,
    allow_large: bool,
    action: String,
    kind: String,
    groups: Vec<compose::Group>,
    ids: Vec<String>,
    branches: Vec<actions::Selected>,
    mainline: Option<usize>,
    expected_head: String,
    expected_branch: String,
    onto: Option<String>,
    interactive: bool,
    actions: Option<Vec<String>>,
    options: Option<sequencer::bisect::Options>,
    choice: String,
    content: String,
    expected: Option<conflicts::ConflictFile>,
    show_stashes: bool,
    hidden_branches: Vec<String>,
    reveal: Option<String>,
    query: String,
    filters: Option<history::SearchFilters>,
    id: String,
    file: String,
    group: String,
    paths: Vec<String>,
    summary: String,
    description: String,
    author: String,
    email: String,
}
// The host supplies the root and mode independently of web content. Never
// accept arbitrary paths, executables, Git subcommands or options from JS.
fn run(path: &Path, writable: bool, r: Request) -> Result<Value, String> {
    linked::common(path, &r.workspace_root)?;
    if !r.id.is_empty()
        && (!matches!(r.id.len(), 40 | 64) || !r.id.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return Err("无效提交".into());
    }
    match r.op.as_str() {
        "ai_context" if !r.id.is_empty() || r.action == "message" => compose::run(path, &r),
        "ai_context" | "compose" if writable => compose::run(path, &r),
        "repository_file" if writable || r.action == "read" => Ok(json!(files::file_action(
            path,
            &r.file,
            &r.action,
            Some(&r.content),
            r.original.as_deref(),
            r.confirm
        )?)),
        "repository_reword_preview" => Ok(json!(reword::preview_reword(path, &r.id)?)),
        "repository_squash_preview" => Ok(json!(squash::preview_squash(path, &r.ids)?)),
        "repository_reword" | "repository_squash" if writable => {
            if !r.email.is_empty() {
                set_identity(&r)?
            }
            if r.op == "repository_reword" {
                Ok(json!(reword::reword_commit(
                    path,
                    &r.id,
                    &r.summary,
                    &r.description,
                    &r.expected_head,
                    r.confirm
                )?))
            } else {
                Ok(json!(squash::squash_commits(
                    path,
                    &r.ids,
                    &r.summary,
                    &r.description,
                    &r.expected_head,
                    r.confirm
                )?))
            }
        }
        "stash_remove_file" if writable && !r.id.is_empty() => {
            Ok(json!(stash::remove_stash_file(path, &r.id, &r.file)?))
        }
        "find_file" => {
            let out = repository::git(
                path,
                &[
                    "ls-files",
                    "-z",
                    "--cached",
                    "--others",
                    "--exclude-standard",
                ],
            )?;
            if !out.status.success() {
                return Err("无法列出仓库文件".into());
            }
            let q = r.query.to_lowercase();
            Ok(json!(
                out.stdout
                    .split(|b| *b == 0)
                    .filter_map(|b| std::str::from_utf8(b).ok())
                    .filter(|s| !s.is_empty() && s.to_lowercase().contains(&q))
                    .take(200)
                    .collect::<Vec<_>>()
            ))
        }
        "tree_check" => Ok(json!(true)),
        "tree_list" => linked::manage(path, &r),
        "tree_add" | "tree_remove" | "tree_lock" | "tree_unlock" if writable => {
            linked::manage(path, &r)
        }
        "open" => Ok(json!(repository::inspect_repository(path)?)),
        "repository_history" => Ok(json!(history::read_graph_page(
            path,
            r.limit.clamp(1, 20000),
            r.show_tags,
            r.show_stashes,
            &r.hidden_branches,
            r.reveal.as_deref(),
            false
        )?)),
        "repository_search_commits" => Ok(json!(history::search_commits_filtered(
            path,
            &r.query,
            &r.filters.unwrap_or_default()
        )?)),
        "changes" => Ok(json!(worktree::read_worktree_changes(path)?)),
        "details" if !r.id.is_empty() => {
            Ok(json!(commit_details::read_commit_details(path, &r.id)?))
        }
        "diff" if !r.id.is_empty() => Ok(json!(commit_details::read_commit_diff_options(
            path,
            &r.id,
            &r.file,
            r.ignore_whitespace,
            r.allow_large
        )?)),
        "diff" => Ok(json!(diff::read_diff_options(
            path,
            &r.file,
            &r.group,
            r.ignore_whitespace,
            r.allow_large
        )?)),
        "repository_hunk" if writable => {
            hunks::update_hunk_lines(
                path,
                &r.file,
                &r.group,
                r.index,
                &r.expected_patch,
                &r.action,
                r.selected_lines.as_deref(),
            )?;
            Ok(json!(true))
        }
        "repository_conflict" => Ok(json!(conflicts::read_conflict(path, &r.file)?)),
        "repository_resolve_conflict" if writable => {
            conflicts::resolve_conflict(
                path,
                r.expected.as_ref().ok_or("缺少冲突快照")?,
                &r.choice,
                &r.content,
            )?;
            stash::finish_pending_pop(path)?;
            Ok(json!(true))
        }
        "repository_file_content" => Ok(json!(file_view::read_file_content(
            path,
            &r.file,
            (!r.group.is_empty()).then_some(r.group.as_str()),
            (!r.id.is_empty()).then_some(r.id.as_str())
        )?)),
        "repository_file_history" => Ok(json!(file_history::read_file_history(
            path,
            &r.file,
            (!r.id.is_empty()).then_some(r.id.as_str())
        )?)),
        "repository_file_blame" => Ok(json!(file_history::read_file_blame(path, &r.file, &r.id)?)),
        "stage" | "unstage" if writable => {
            Ok(json!(staging::update_stage(path, Some(r.paths), &r.op)?))
        }
        "amend" if writable && !r.id.is_empty() => {
            set_identity(&r)?;
            Ok(json!(commit::amend_commit(
                path,
                &r.summary,
                &r.description,
                &r.id,
                r.skip_hooks
            )?))
        }
        "stash_save" if writable => {
            if !r.email.is_empty() {
                set_identity(&r)?;
            }
            stash::create_stash(path, &r.summary, (!r.paths.is_empty()).then_some(r.paths))?;
            Ok(json!(true))
        }
        "stashes" => Ok(json!(stash::read_stashes(path)?)),
        "stash_apply" | "stash_drop" | "stash_pop" if writable && !r.id.is_empty() => {
            Ok(json!(stash::stash_action(path, &r.id, &r.op[6..])?))
        }
        "discard" if writable && !r.paths.is_empty() => {
            if !r.email.is_empty() {
                set_identity(&r)?;
            }
            let (undo, _) = staging::discard_files(path, &r.paths)?;
            Ok(json!(undo))
        }
        "restore" if writable && !r.id.is_empty() => {
            Ok(json!(restore::restore_files(path, &r.id, &r.paths, true)?))
        }
        "ignore" if writable && path.join(".gitignore").is_symlink() => {
            Err("不允许写入链接形式的 .gitignore".into())
        }
        "ignore" if writable => Ok(json!(ignore::ignore_files(path, &r.paths, false)?)),
        "untrack" if writable => Ok(json!(ignore::untrack_files(path, &r.paths)?)),
        "commit" if writable => {
            set_identity(&r)?;
            Ok(json!(commit::create_commit(
                path,
                &r.summary,
                &r.description,
                false
            )?))
        }
        "repository_rebase_preview" | "repository_reset_preview" | "bisect_visualize" => {
            sequence::run(path, r)
        }
        "repository_commit_operation" if r.action == "status" => sequence::run(path, r),
        _ if writable && sequence::WRITES.contains(&r.op.as_str()) => sequence::run(path, r),
        "references" | "deletion_preview" | "branch_loss" | "tag_details" | "head_message" => {
            actions::run(path, &r)
        }
        _ if writable && actions::WRITES.contains(&r.op.as_str()) => actions::run(path, &r),
        "identity" | "sync_info" | "lease_info" | "workflow_tip" => sync::run(path, &r),
        _ if writable => sync::run(path, &r),
        _ => Err("只读仓库或操作不可用".into()),
    }
}
fn set_identity(r: &Request) -> Result<(), String> {
    if r.author.trim().is_empty()
        || !r.email.contains('@')
        || [&r.author, &r.email]
            .iter()
            .any(|s| s.contains(['<', '>', '\n', '\r', '\0']))
    {
        return Err("请填写有效的提交姓名和邮箱".into());
    }
    // This executable handles one request in a single thread.
    for key in ["AUTHOR", "COMMITTER"] {
        unsafe {
            env::set_var(format!("GIT_{key}_NAME"), r.author.trim());
            env::set_var(format!("GIT_{key}_EMAIL"), r.email.trim());
        }
    }
    Ok(())
}
fn setup(path: &Path, private: &Path, writable: bool) -> Result<(), String> {
    if let Some(git) = option_env!("GITILLA_BUNDLED_GIT") {
        let bin = Path::new(git).parent().ok_or("Git 路径不可用")?;
        unsafe {
            env::set_var("PATH", bin);
            env::set_var("GIT_EXEC_PATH", bin);
            env::set_var("HOME", private);
            env::set_var("TMPDIR", private);
        }
    }
    let mut overrides = vec![
        ("safe.directory", path.as_os_str()),
        ("core.fsmonitor", "false".as_ref()),
        ("gc.auto", "0".as_ref()),
        ("maintenance.auto", "false".as_ref()),
    ];
    if !writable {
        overrides.push(("core.hooksPath", "/dev/null".as_ref()));
    }
    unsafe {
        for (k, v) in [
            ("GIT_CONFIG_GLOBAL", "/dev/null"),
            ("GIT_CONFIG_NOSYSTEM", "1"),
            ("GIT_OPTIONAL_LOCKS", "0"),
            ("GIT_TERMINAL_PROMPT", "0"),
            ("GIT_NO_LAZY_FETCH", "1"),
            ("GIT_ALLOW_PROTOCOL", ""),
        ] {
            env::set_var(k, v);
        }
        env::set_var("GIT_CONFIG_COUNT", overrides.len().to_string());
        for (i, (k, v)) in overrides.iter().enumerate() {
            env::set_var(format!("GIT_CONFIG_KEY_{i}"), k);
            env::set_var(format!("GIT_CONFIG_VALUE_{i}"), v);
        }
    }
    Ok(())
}
// HarmonyOS presents picker-backed folders under the document provider UID.
// Trust only the additional validated destination in this short-lived worker.
fn trust_destination(path: &Path) -> Result<(), String> {
    let i = env::var("GIT_CONFIG_COUNT")
        .ok()
        .and_then(|s| s.parse::<usize>().ok())
        .ok_or("Git 配置不可用")?;
    unsafe {
        env::set_var(format!("GIT_CONFIG_KEY_{i}"), "safe.directory");
        env::set_var(format!("GIT_CONFIG_VALUE_{i}"), path);
        env::set_var("GIT_CONFIG_COUNT", (i + 1).to_string());
    }
    Ok(())
}
fn main() {
    let args: Vec<_> = env::args().collect();
    if args.len() == 2 && env::var_os("GITILLA_REBASE_ORDER").is_some() {
        if sequence::edit(Path::new(&args[1])).is_err() {
            std::process::exit(1)
        }
        return;
    }
    let mut next = None;
    let result = (|| {
        if args.len() != 4 {
            return Err("Invalid invocation".into());
        }
        let mut body = Vec::new();
        std::io::stdin()
            .take(24 * 1024 * 1024 + 1)
            .read_to_end(&mut body)
            .map_err(|e| e.to_string())?;
        if body.len() > 24 * 1024 * 1024 {
            body.fill(0);
            return Err("请求超过 24 MiB".into());
        }
        let parsed = serde_json::from_slice(&body);
        body.fill(0);
        let request: Request = parsed.map_err(|_| "无效请求")?;
        let root = Path::new(&args[1]);
        let writable = matches!(args[2].as_str(), "workspace" | "network")
            && (sequence::WRITES.contains(&request.op.as_str())
                || actions::WRITES.contains(&request.op.as_str())
                || matches!(
                    request.op.as_str(),
                    "repository_reword"
                        | "repository_squash"
                        | "stash_remove_file"
                        | "repository_file"
                        | "repository_undo"
                        | "tree_add"
                        | "tree_remove"
                        | "tree_lock"
                        | "tree_unlock"
                        | "amend"
                        | "stash_save"
                        | "stash_apply"
                        | "stash_drop"
                        | "stash_pop"
                        | "discard"
                        | "restore"
                        | "ignore"
                        | "untrack"
                        | "repository_hunk"
                        | "repository_resolve_conflict"
                        | "stage"
                        | "unstage"
                        | "commit"
                        | "ai_context"
                        | "compose"
                        | "fetch"
                        | "pull"
                        | "push"
                        | "remote_add"
                        | "remote_edit"
                        | "remote_remove"
                        | "merge_ff"
                        | "branch_create"
                        | "branch_switch"
                ));
        setup(root, Path::new(&args[3]), writable && !request.skip_hooks)?;
        if args[2] == "create" && matches!(request.op.as_str(), "init" | "clone") {
            // Only the host supplies both the authorized parent and job directory.
            return sync::create(root, Path::new(&args[3]), &request);
        }
        journal::dispatch(root, writable, request, &mut next)
    })();
    let mut reply = match result {
        Ok(data) if data.get("pendingPull") == Some(&Value::Bool(true)) => json!({"data":data["message"]}),
        Ok(data) => json!({"data":data}),
        Err(error) => json!({"error":error}),
    };
    if let Some(next) = next {
        reply["journal"] = Value::String(next);
    }
    println!("{reply}");
}

#[cfg(test)]
mod port_tests {
    use super::*;
    use crate::test_support::Fixture;

    #[test]
    fn graph_matches_git_stash_without_touching_index_or_refs() {
        let repo = Fixture::new("port-stash");
        repo.write("test.txt", "one");
        repo.commit("root");
        let read = || {
            run(
                &repo.0,
                false,
                Request {
                    op: "repository_history".into(),
                    show_stashes: true,
                    limit: 200,
                    ..Default::default()
                },
            )
            .unwrap()
        };
        assert!(
            read()["refs"]
                .as_array()
                .unwrap()
                .iter()
                .all(|r| r["kind"] != "stash")
        );
        for version in ["two", "three"] {
            repo.write("test.txt", version);
            repo.run(&["stash", "push", "-m", version]);
        }
        let index = std::fs::read(repo.0.join(".git/index")).unwrap();
        let before = stash::read_stashes(&repo.0).unwrap();
        assert_eq!(before.len(), 2);
        let graph = read();
        assert!(graph["wip"].is_null());
        let actual: Vec<_> = graph["refs"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|r| r["kind"] == "stash")
            .collect();
        assert_eq!(actual.len(), 2);
        for (entry, r) in before.iter().zip(actual) {
            assert_eq!(r["target"], entry.id);
            assert_eq!(r["name"], entry.selector);
        }
        let after = stash::read_stashes(&repo.0).unwrap();
        assert_eq!(json!(before), json!(after));
        assert_eq!(index, std::fs::read(repo.0.join(".git/index")).unwrap());
    }
}
