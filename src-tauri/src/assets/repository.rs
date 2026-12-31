use rusqlite::{Connection, OptionalExtension, params};

use crate::error::{AppError, AppResult};
use crate::media::ffmpeg::MediaInfo;
use crate::util::{now_iso, sanitize_filename};

/// 数据行（不含绝对路径与缩略图 data URL，由 service 层补齐）。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetRow {
    pub id: String,
    pub project_id: String,
    pub name: String,
    pub kind: String,
    pub relative_path: String,
    pub content_hash: String,
    pub thumbnail_path: Option<String>,
    pub media_info: MediaInfo,
    pub tags: Vec<String>,
    pub group_name: String,
    pub favorite: bool,
    pub source: String,
    pub job_id: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

const COLUMNS: &str = "id, project_id, name, kind, relative_path, content_hash, thumbnail_path, media_info, tags, source, job_id, created_at, updated_at, group_name, favorite";

fn row_to_asset(row: &rusqlite::Row<'_>) -> rusqlite::Result<AssetRow> {
    let media_raw: String = row.get(7)?;
    let tags_raw: String = row.get(8)?;
    Ok(AssetRow {
        id: row.get(0)?,
        project_id: row.get(1)?,
        name: row.get(2)?,
        kind: row.get(3)?,
        relative_path: row.get(4)?,
        content_hash: row.get(5)?,
        thumbnail_path: row.get(6)?,
        media_info: serde_json::from_str(&media_raw).unwrap_or_default(),
        tags: serde_json::from_str(&tags_raw).unwrap_or_default(),
        source: row.get(9)?,
        job_id: row.get(10)?,
        created_at: row.get(11)?,
        updated_at: row.get(12)?,
        group_name: row.get(13)?,
        favorite: row.get(14)?,
    })
}

pub fn list(conn: &Connection, project_id: &str) -> AppResult<Vec<AssetRow>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {COLUMNS} FROM assets WHERE project_id = ?1 ORDER BY created_at DESC"
    ))?;
    let rows = stmt.query_map(params![project_id], row_to_asset)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn find(conn: &Connection, id: &str) -> AppResult<Option<AssetRow>> {
    let sql = format!("SELECT {COLUMNS} FROM assets WHERE id = ?1");
    let row = conn.query_row(&sql, params![id], row_to_asset).optional()?;
    Ok(row)
}

pub fn get(conn: &Connection, id: &str) -> AppResult<AssetRow> {
    find(conn, id)?.ok_or_else(|| AppError::NotFound(format!("素材 {id}")))
}

pub fn insert(conn: &Connection, asset: &AssetRow) -> AppResult<()> {
    conn.execute(
        "INSERT INTO assets (id, project_id, name, kind, relative_path, content_hash, thumbnail_path, media_info, tags, source, job_id, created_at, updated_at, group_name, favorite)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
        params![
            asset.id,
            asset.project_id,
            asset.name,
            asset.kind,
            asset.relative_path,
            asset.content_hash,
            asset.thumbnail_path,
            serde_json::to_string(&asset.media_info).unwrap_or_else(|_| "{}".into()),
            serde_json::to_string(&asset.tags).unwrap_or_else(|_| "[]".into()),
            asset.source,
            asset.job_id,
            asset.created_at,
            asset.updated_at,
            asset.group_name,
            asset.favorite,
        ],
    )?;
    Ok(())
}

pub fn update(conn: &Connection, id: &str, name: &str, tags: &[String]) -> AppResult<()> {
    let changed = conn.execute(
        "UPDATE assets SET name = ?2, tags = ?3, updated_at = ?4 WHERE id = ?1",
        params![
            id,
            name,
            serde_json::to_string(tags).unwrap_or_else(|_| "[]".into()),
            now_iso()
        ],
    )?;
    if changed == 0 {
        return Err(AppError::NotFound(format!("素材 {id}")));
    }
    Ok(())
}

pub fn delete(conn: &Connection, id: &str) -> AppResult<()> {
    let changed = conn.execute("DELETE FROM assets WHERE id = ?1", params![id])?;
    if changed == 0 {
        return Err(AppError::NotFound(format!("素材 {id}")));
    }
    Ok(())
}

/// 根据扩展名判断素材类型。
pub fn kind_from_name(name: &str) -> &'static str {
    let ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "mp4" | "mov" | "webm" | "mkv" | "avi" | "m4v" => "video",
        "jpg" | "jpeg" | "png" | "gif" | "webp" | "bmp" | "svg" => "image",
        "mp3" | "wav" | "aac" | "m4a" | "flac" | "ogg" => "audio",
        _ => "other",
    }
}

pub fn display_name_from_path(path: &std::path::Path) -> String {
    path.file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "素材".into())
}

pub fn safe_file_name(input: &str) -> String {
    sanitize_filename(input)
}
