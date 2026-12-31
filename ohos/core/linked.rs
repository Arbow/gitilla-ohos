// A Git pointer is accepted only when the linked and primary worktrees
// are direct siblings in the same picker grant and mutually reference each other.
use crate::{Request, sync, worktrees};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
};
type Result<T> = std::result::Result<T, String>;

fn line(p: &Path) -> Result<String> {
    let m = p.symlink_metadata().map_err(|_| "工作树记录不可用")?;
    if !m.is_file() || m.len() > 8192 {
        return Err("工作树记录无效".into());
    }
    Ok(fs::read_to_string(p)
        .map_err(|_| "工作树记录不可读")?
        .trim_end()
        .to_string())
}
fn dir(p: &Path) -> bool {
    p.symlink_metadata().is_ok_and(|m| m.is_dir())
}
fn resolve(base: &Path, s: &str) -> PathBuf {
    // Reject paths whose meaning depends on a symlink before "..".
    if s.split('/')
        .skip_while(|x| *x == ".." || *x == ".")
        .any(|x| x == "..")
    {
        return PathBuf::new();
    }
    let mut result = PathBuf::new();
    for c in base.join(s).components() {
        if c == std::path::Component::ParentDir {
            result.pop();
        } else {
            result.push(c)
        }
    }
    result
}
pub fn common(p: &Path, parent: &str) -> Result<PathBuf> {
    let bad = "工作树与主仓库须在同一个已授权工作区内";
    let marker = p.join(".git");
    if !p.is_absolute() || !dir(p) {
        return Err(bad.into());
    }
    if dir(&marker) {
        return Ok(marker);
    }
    let base = Path::new(parent);
    if base.as_os_str().is_empty() || p.parent() != Some(base) {
        return Err(bad.into());
    }
    let pointer = line(&marker)?;
    let admin = resolve(p, pointer.strip_prefix("gitdir: ").ok_or(bad)?);
    let shared = admin.ancestors().nth(2).ok_or(bad)?;
    let main = shared.parent().ok_or(bad)?;
    if main.parent() != Some(base)
        || !admin.parent().unwrap().ends_with(".git/worktrees")
        || ![main, shared, admin.parent().unwrap(), &admin]
            .into_iter()
            .all(dir)
        || resolve(&admin, &line(&admin.join("commondir"))?) != shared
        || resolve(&admin, &line(&admin.join("gitdir"))?) != marker
    {
        return Err(bad.into());
    }
    Ok(shared.into())
}
pub fn manage(p: &Path, r: &Request) -> Result<Value> {
    let base = Path::new(&r.workspace_root);
    if p.parent() != Some(base) {
        return Err("请先打开包含主仓库的工作区".into());
    }
    let shared = common(p, &r.workspace_root)?;
    if r.op == "tree_list" {
        let mut trees = worktrees::list_worktrees_raw(p)?;
        trees.retain(|t| {
            let target = Path::new(&t.path);
            target.parent() == Some(base)
                && common(target, &r.workspace_root).is_ok_and(|d| d == shared)
        });
        return Ok(json!(trees));
    }
    let folder = r.folder.as_str();
    if folder.trim() != folder
        || folder.is_empty()
        || folder.starts_with('.')
        || folder.contains(['/', '\\'])
        || folder.chars().any(char::is_control)
        || folder == "node_modules"
    {
        return Err("无效工作树目录名".into());
    }
    let target = base.join(folder);
    let dest = target.to_str().ok_or("工作树路径无效")?;
    crate::trust_destination(&target)?;
    if r.op == "tree_add" {
        if target.symlink_metadata().is_ok() {
            return Err("目录已存在".into());
        }
        worktrees::add_worktree_with_copy(p, dest, &r.action, "local", &r.target, &r.branch, &[])?;
    } else {
        if common(&target, &r.workspace_root)? != shared || target.join(".git").is_dir() {
            return Err("未找到对应的链接工作树".into());
        }
        match r.op.as_str() {
            "tree_lock" | "tree_unlock" => {
                worktrees::lock_worktree(p, dest, r.op == "tree_lock", &r.summary)?
            }
            "tree_remove" if r.confirm && p != target => {
                sync::clean(&target)?;
                if !sync::read(
                    &target,
                    &[
                        "ls-files",
                        "--others",
                        "--ignored",
                        "--exclude-standard",
                        "--directory",
                    ],
                )?
                .is_empty()
                {
                    return Err("工作树含忽略文件，请先移走".into());
                }
                worktrees::remove_worktree(p, dest, false, "none")?;
            }
            _ => return Err("请切换到其他工作树并确认移除".into()),
        }
    }
    Ok(json!(dest))
}
