use rusqlite::{Connection, OptionalExtension, params};

use crate::error::{AppError, AppResult};
use crate::timeline::model::{ExportRecord, TimelineClip, TimelineSettings};
use crate::util::now_iso;

pub fn load_settings(conn: &Connection, project_id: &str) -> AppResult<TimelineSettings> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT settings FROM timeline_state WHERE project_id = ?1",
            params![project_id],
            |row| row.get(0),
        )
        .optional()?;
    Ok(raw
        .and_then(|text| serde_json::from_str::<TimelineSettings>(&text).ok())
        .unwrap_or_default())
}

pub fn load_clips(conn: &Connection, project_id: &str) -> AppResult<Vec<TimelineClip>> {
    let mut stmt = conn.prepare(
        "SELECT c.id, c.project_id, c.asset_id, c.track, c.start_time, c.duration, c.trim_start,
                c.transition, c.transition_duration, c.text_content, c.label, c.order_index,
                a.name, a.kind, a.relative_path, a.media_info, c.volume_keyframes, c.opacity_keyframes, c.video_transform
         FROM timeline_clips c
         LEFT JOIN assets a ON a.id = c.asset_id
         WHERE c.project_id = ?1
         ORDER BY c.track ASC, c.start_time ASC, c.order_index ASC, c.rowid ASC",
    )?;
    let rows = stmt.query_map(params![project_id], |row| {
        let media_raw: Option<String> = row.get(15)?;
        let asset_duration = media_raw
            .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
            .and_then(|value| value["duration"].as_f64());
        let read_frames = |index: usize| {
            serde_json::from_str(&row.get::<_, String>(index)?).map_err(|err| {
                rusqlite::Error::FromSqlConversionFailure(
                    index,
                    rusqlite::types::Type::Text,
                    Box::new(err),
                )
            })
        };
        Ok(TimelineClip {
            id: row.get(0)?,
            project_id: row.get(1)?,
            asset_id: row.get(2)?,
            track: row.get(3)?,
            start_time: row.get(4)?,
            duration: row.get(5)?,
            trim_start: row.get(6)?,
            transition: row.get(7)?,
            transition_duration: row.get(8)?,
            volume_keyframes: read_frames(16)?,
            opacity_keyframes: read_frames(17)?,
            transform: serde_json::from_str(&row.get::<_, String>(18)?).map_err(|err| {
                rusqlite::Error::FromSqlConversionFailure(
                    18,
                    rusqlite::types::Type::Text,
                    Box::new(err),
                )
            })?,
            text_content: row.get(9)?,
            label: row.get(10)?,
            order_index: row.get(11)?,
            asset_name: row.get(12)?,
            asset_kind: row.get(13)?,
            asset_relative_path: row.get(14)?,
            asset_absolute_path: None,
            asset_duration,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn save_all(
    tx: &rusqlite::Transaction<'_>,
    project_id: &str,
    settings: &TimelineSettings,
    clips: &[TimelineClip],
) -> AppResult<()> {
    let now = now_iso();
    tx.execute(
        "INSERT INTO timeline_state (project_id, settings, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(project_id) DO UPDATE SET settings = excluded.settings, updated_at = excluded.updated_at",
        params![
            project_id,
            serde_json::to_string(settings).unwrap_or_else(|_| "{}".into()),
            now
        ],
    )?;
    tx.execute(
        "DELETE FROM timeline_clips WHERE project_id = ?1",
        params![project_id],
    )?;
    for clip in clips {
        tx.execute(
            "INSERT INTO timeline_clips (id, project_id, asset_id, track, start_time, duration, trim_start, transition, transition_duration, text_content, label, order_index, created_at, updated_at, opacity_keyframes, volume_keyframes, video_transform)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?13, ?14, ?15, ?16)",
            params![
                clip.id,
                project_id,
                clip.asset_id,
                clip.track,
                clip.start_time,
                clip.duration,
                clip.trim_start,
                clip.transition,
                clip.transition_duration,
                clip.text_content,
                clip.label,
                clip.order_index,
                now,
                serde_json::to_string(&clip.opacity_keyframes)
                    .map_err(|err| AppError::Internal(err.to_string()))?,
                serde_json::to_string(&clip.volume_keyframes)
                    .map_err(|err| AppError::Internal(err.to_string()))?,
                serde_json::to_string(&clip.transform)
                    .map_err(|err| AppError::Internal(err.to_string()))?,
            ],
        )?;
    }
    Ok(())
}

pub fn insert_export(
    conn: &Connection,
    id: &str,
    project_id: &str,
    name: &str,
    relative_path: &str,
) -> AppResult<()> {
    conn.execute(
        "INSERT INTO exports (id, project_id, name, relative_path, status, created_at) VALUES (?1, ?2, ?3, ?4, 'running', ?5)",
        params![id, project_id, name, relative_path, now_iso()],
    )?;
    Ok(())
}

pub fn finish_export_row(
    conn: &Connection,
    id: &str,
    status: &str,
    error_message: Option<&str>,
) -> AppResult<()> {
    conn.execute(
        "UPDATE exports SET status = ?2, error_message = ?3, finished_at = ?4 WHERE id = ?1",
        params![id, status, error_message, now_iso()],
    )?;
    Ok(())
}

pub fn get_export(conn: &Connection, id: &str) -> AppResult<ExportRecord> {
    let record = conn
        .query_row(
            "SELECT id, project_id, name, relative_path, status, error_message, created_at, finished_at FROM exports WHERE id = ?1",
            params![id],
            |row| {
                Ok(ExportRecord {
                    id: row.get(0)?,
                    project_id: row.get(1)?,
                    name: row.get(2)?,
                    relative_path: row.get(3)?,
                    status: row.get(4)?,
                    error_message: row.get(5)?,
                    created_at: row.get(6)?,
                    finished_at: row.get(7)?,
                    absolute_path: String::new(),
                })
            },
        )
        .optional()?;
    record.ok_or_else(|| AppError::NotFound(format!("导出记录 {id}")))
}

pub fn list_exports(conn: &Connection, project_id: &str) -> AppResult<Vec<ExportRecord>> {
    let mut stmt = conn.prepare(
        "SELECT id, project_id, name, relative_path, status, error_message, created_at, finished_at FROM exports WHERE project_id = ?1 ORDER BY created_at DESC",
    )?;
    let rows = stmt.query_map(params![project_id], |row| {
        Ok(ExportRecord {
            id: row.get(0)?,
            project_id: row.get(1)?,
            name: row.get(2)?,
            relative_path: row.get(3)?,
            status: row.get(4)?,
            error_message: row.get(5)?,
            created_at: row.get(6)?,
            finished_at: row.get(7)?,
            absolute_path: String::new(),
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

/// 启动恢复：上次退出时仍处于 running 的导出记录标记为失败。
pub fn recover_interrupted_exports(conn: &Connection) -> AppResult<usize> {
    let changed = conn.execute(
        "UPDATE exports SET status = 'failed', error_message = '应用在导出过程中退出，导出已中断', finished_at = ?1 WHERE status = 'running'",
        params![now_iso()],
    )?;
    Ok(changed)
}
