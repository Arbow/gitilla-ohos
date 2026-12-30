use crate::{Request, branches, repository, sequencer, set_identity, sync::read};
use serde_json::{Value, json};
use std::{env, fs, path::Path};

pub const WRITES: &[&str] = &["repository_commit_operation", "repository_bisect", "reset"];
pub fn run(path: &Path, r: Request) -> Result<Value, String> {
    // Normal repositories live directly under .git. Avoid seven rev-parse
    // subprocesses and a second worktree scan on the idle path.
    if r.op == "repository_commit_operation"
        && r.action == "status"
        && path.join(".git").is_dir()
        && [
            "rebase-merge",
            "rebase-apply",
            "REVERT_HEAD",
            "CHERRY_PICK_HEAD",
            "MERGE_HEAD",
            "sequencer",
            "BISECT_LOG",
        ]
        .iter()
        .all(|n| matches!(path.join(".git").join(n).try_exists(), Ok(false)))
    {
        return Ok(
            json!({"kind":null,"active":false,"conflicts":0,"detail":"","source":null,"target":null,"bisect":null}),
        );
    }
    let onto = r.onto.as_deref().unwrap_or("");
    let action = r.action.as_str();
    if !r.email.is_empty() && action != "status" {
        set_identity(&r)?
    }
    let head = &r.expected_head;
    let branch = &r.expected_branch;
    match r.op.as_str() {
        "repository_commit_operation" => {
            let state = match r.kind.as_str() {
                "merge" => sequencer::run_merge(path, action, onto, head, branch)?,
                "rebase" => sequencer::run_rebase(
                    path,
                    action,
                    onto,
                    &r.ids,
                    head,
                    branch,
                    r.interactive,
                    r.actions.as_deref().unwrap_or_default(),
                )?,
                "cherry-pick" | "revert" => sequencer::run_operation(
                    path, &r.kind, r.mainline, action, &r.ids, head, branch,
                )?,
                _ => return Err("不支持的提交操作".into()),
            };
            Ok(json!(state))
        }
        "repository_rebase_preview" => Ok(json!(sequencer::preview_rebase(path, onto)?)),
        "repository_bisect" => Ok(json!(sequencer::bisect::execute(
            path,
            action,
            r.options.unwrap_or_default()
        )?)),
        "bisect_visualize" => Ok(json!(read(
            path,
            &[
                "--no-pager",
                "bisect",
                "visualize",
                "--format=%H %s",
                "--no-patch",
                "--max-count=501"
            ]
        )?)),
        "repository_reset_preview" if !r.id.is_empty() => {
            Ok(json!(branches::preview_reset(path, &r.id)?))
        }
        "reset" if r.confirm && !r.id.is_empty() => {
            let repo = repository::inspect_repository(path)?;
            if head.is_empty()
                || repo.head.as_ref() != Some(head)
                || repo.branch.as_ref() != Some(branch)
            {
                return Err("当前提交或分支已更新，请重新确认重置目标".into());
            }
            repository::ensure_idle(path)?;
            Ok(json!(branches::update_branch(
                path, "reset", "commit", &r.id, &r.target
            )?))
        }
        _ => Err("请先确认目标和操作".into()),
    }
}

// Git starts the signed worker with just the todo path as its argument. Only
// reorder Git-generated pick lines and refuse an unexpected or ambiguous plan.
pub fn edit(path: &Path) -> Result<(), ()> {
    if path.file_name() != Some("git-rebase-todo".as_ref())
        || path.parent().and_then(Path::file_name) != Some("rebase-merge".as_ref())
        || !path.symlink_metadata().is_ok_and(|m| m.is_file())
    {
        return Err(());
    }
    let order = env::var("GITILLA_REBASE_ORDER").map_err(|_| ())?;
    let actions = env::var("GITILLA_REBASE_ACTIONS").map_err(|_| ())?;
    let contents = fs::read_to_string(path).map_err(|_| ())?;
    let mut src = vec![];
    for line in contents
        .lines()
        .filter(|s| !s.trim().is_empty() && !s.starts_with('#'))
    {
        let rest = line.strip_prefix("pick ").ok_or(())?;
        let oid = rest.split_whitespace().next().ok_or(())?;
        if !oid.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(());
        }
        src.push((oid, rest));
    }
    let mut output = String::new();
    let mut ops = actions.split(',');
    for id in order.split(',') {
        let op = if actions.is_empty() {
            "pick"
        } else {
            ops.next().ok_or(())?
        };
        if !matches!(op, "pick" | "squash" | "drop")
            || !matches!(id.len(), 40 | 64)
            || !id.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err(());
        }
        let pos = src
            .iter()
            .position(|(oid, _)| id.starts_with(oid))
            .ok_or(())?;
        let (_, tail) = src.remove(pos);
        output.push_str(&format!("{op} {tail}\n"));
    }
    if !src.is_empty() || output.is_empty() || !actions.is_empty() && ops.next().is_some() {
        return Err(());
    }
    fs::write(path, output).map_err(|_| ())
}
