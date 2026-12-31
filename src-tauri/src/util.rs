use std::path::{Path, PathBuf};

use chrono::{SecondsFormat, Utc};
use rusqlite::{Connection, OptionalExtension, params};

use crate::error::{AppError, AppResult};

pub fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

/// 读取项目的根目录。
pub fn project_root(conn: &Connection, project_id: &str) -> AppResult<PathBuf> {
    let root: Option<String> = conn
        .query_row(
            "SELECT root_dir FROM projects WHERE id = ?1",
            params![project_id],
            |row| row.get(0),
        )
        .optional()?;
    root.map(PathBuf::from)
        .ok_or_else(|| AppError::ProjectNotFound(project_id.to_string()))
}

/// 确保路径位于给定根目录内（防止 `..` 穿越或绝对路径逃逸）。
pub fn ensure_within(root: &Path, candidate: &Path) -> AppResult<()> {
    if candidate.starts_with(root) {
        Ok(())
    } else {
        Err(AppError::Validation("路径超出项目目录范围".into()))
    }
}

/// 将相对路径解析为项目根目录下的绝对路径，并校验不越界。
pub fn resolve_relative(root: &Path, relative: &str) -> AppResult<PathBuf> {
    let path = Path::new(relative);
    if path.is_absolute() {
        return Err(AppError::Validation("不允许使用绝对路径".into()));
    }
    let joined = root.join(path);
    ensure_within(root, &joined)?;
    Ok(joined)
}

/// 生成一段简短的文件名（去除路径分隔符与控制字符）。
pub fn sanitize_filename(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.').trim();
    if trimmed.is_empty() {
        "未命名".to_string()
    } else {
        trimmed.chars().take(80).collect()
    }
}

/// 当前毫秒时间戳（用于 mock 进度等）。
pub fn now_millis() -> i64 {
    Utc::now().timestamp_millis()
}
