#![allow(dead_code)]
#[macro_use]
#[path = "../../src-tauri/src/app_error.rs"]
mod app_error;
#[path = "../../src-tauri/src/activity.rs"]
mod activity;
#[path = "../../src-tauri/src/commit.rs"]
mod commit;
#[path = "../../src-tauri/src/commit_details.rs"]
mod commit_details;
#[path = "../../src-tauri/src/diagnostics.rs"]
mod diagnostics;
#[path = "../../src-tauri/src/diff.rs"]
mod diff;
#[path = "../../src-tauri/src/history.rs"]
mod history;
#[path = "../../src-tauri/src/hunks.rs"]
mod hunks;
#[path = "../../src-tauri/src/init.rs"]
mod init;
#[path = "../../src-tauri/src/repository.rs"]
mod repository;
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
    depth: i32,
    remote: String,
    url: String,
    username: String,
    token: String,
    branch: String,
    target: String,
    track: bool,
    skip_hooks: bool,
    proxy: String,
    limit: usize,
    show_tags: bool,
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
    if !path.is_absolute()
        || !std::fs::symlink_metadata(path).is_ok_and(|m| m.is_dir())
        || !std::fs::symlink_metadata(path.join(".git")).is_ok_and(|m| m.is_dir())
    {
        return Err("请选择含 .git 目录的本地仓库根目录".into());
    }
    if !r.id.is_empty()
        && (!matches!(r.id.len(), 40 | 64) || !r.id.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return Err("无效提交".into());
    }
    match r.op.as_str() {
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
            path, &r.id, &r.file, false, false
        )?)),
        "diff" => Ok(json!(diff::read_diff_options(
            path, &r.file, &r.group, false, false
        )?)),
        "stage" | "unstage" if writable => {
            Ok(json!(staging::update_stage(path, Some(r.paths), &r.op)?))
        }
        "commit" if writable => {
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
            Ok(json!(commit::create_commit(
                path,
                &r.summary,
                &r.description,
                false
            )?))
        }
        "identity" | "sync_info" => sync::run(path, &r),
        _ if writable => sync::run(path, &r),
        _ => Err("只读仓库或操作不可用".into()),
    }
}
fn setup(path: &Path, private: &Path, writable: bool) -> Result<(), String> {
    if let Some(git) = option_env!("GITILLA_BUNDLED_GIT") {
        let bin = Path::new(git).parent().ok_or("Git 路径不可用")?;
        unsafe {
            env::set_var("PATH", &bin);
            env::set_var("GIT_EXEC_PATH", &bin);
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
fn main() {
    let args: Vec<_> = env::args().collect();
    let result = (|| {
        if args.len() != 4 {
            return Err("Invalid invocation".into());
        }
        let mut body = Vec::new();
        std::io::stdin()
            .take(131072)
            .read_to_end(&mut body)
            .map_err(|e| e.to_string())?;
        let parsed = serde_json::from_slice(&body);
        body.fill(0);
        let request: Request = parsed.map_err(|_| "无效请求")?;
        let root = Path::new(&args[1]);
        let writable = matches!(args[2].as_str(), "workspace" | "network")
            && matches!(
                request.op.as_str(),
                "stage"
                    | "unstage"
                    | "commit"
                    | "fetch"
                    | "pull"
                    | "push"
                    | "remote_add"
                    | "remote_edit"
                    | "remote_remove"
                    | "merge_ff"
                    | "branch_create"
                    | "branch_switch"
            );
        setup(root, Path::new(&args[3]), writable && !request.skip_hooks)?;
        if args[2] == "create" && matches!(request.op.as_str(), "init" | "clone") {
            // Only the host supplies both the authorized parent and job directory.
            return sync::create(root, Path::new(&args[3]), &request);
        }
        run(root, writable, request)
    })();
    println!(
        "{}",
        match result {
            Ok(data) => json!({"data":data}),
            Err(error) => json!({"error":error}),
        }
    );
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
