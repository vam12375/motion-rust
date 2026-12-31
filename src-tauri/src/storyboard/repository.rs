use rusqlite::{Connection, OptionalExtension, params};

use crate::error::{AppError, AppResult};
use crate::storyboard::model::{Scene, Shot};
use crate::util::now_iso;

const SCENE_COLUMNS: &str = "id, project_id, title, summary, order_index, created_at, updated_at";
const SHOT_COLUMNS: &str = "id, project_id, scene_id, title, prompt, negative_prompt, duration_seconds, aspect_ratio, model, status, output_asset_id, order_index, created_at, updated_at";

fn row_to_scene(row: &rusqlite::Row<'_>) -> rusqlite::Result<Scene> {
    Ok(Scene {
        id: row.get(0)?,
        project_id: row.get(1)?,
        title: row.get(2)?,
        summary: row.get(3)?,
        order_index: row.get(4)?,
        created_at: row.get(5)?,
        updated_at: row.get(6)?,
    })
}

fn row_to_shot(row: &rusqlite::Row<'_>) -> rusqlite::Result<Shot> {
    Ok(Shot {
        id: row.get(0)?,
        project_id: row.get(1)?,
        scene_id: row.get(2)?,
        title: row.get(3)?,
        prompt: row.get(4)?,
        negative_prompt: row.get(5)?,
        duration_seconds: row.get(6)?,
        aspect_ratio: row.get(7)?,
        model: row.get(8)?,
        status: row.get(9)?,
        output_asset_id: row.get(10)?,
        order_index: row.get(11)?,
        created_at: row.get(12)?,
        updated_at: row.get(13)?,
    })
}

pub fn list_scenes(conn: &Connection, project_id: &str) -> AppResult<Vec<Scene>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {SCENE_COLUMNS} FROM scenes WHERE project_id = ?1 ORDER BY order_index ASC, created_at ASC"
    ))?;
    let rows = stmt.query_map(params![project_id], row_to_scene)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn list_shots(conn: &Connection, project_id: &str) -> AppResult<Vec<Shot>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {SHOT_COLUMNS} FROM shots WHERE project_id = ?1 ORDER BY order_index ASC, created_at ASC"
    ))?;
    let rows = stmt.query_map(params![project_id], row_to_shot)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn get_scene(conn: &Connection, id: &str) -> AppResult<Scene> {
    let sql = format!("SELECT {SCENE_COLUMNS} FROM scenes WHERE id = ?1");
    conn.query_row(&sql, params![id], row_to_scene)
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("场景 {id}")))
}

pub fn get_shot(conn: &Connection, id: &str) -> AppResult<Shot> {
    let sql = format!("SELECT {SHOT_COLUMNS} FROM shots WHERE id = ?1");
    conn.query_row(&sql, params![id], row_to_shot)
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("镜头 {id}")))
}

pub fn next_scene_order(conn: &Connection, project_id: &str) -> AppResult<i64> {
    let value: i64 = conn.query_row(
        "SELECT COALESCE(MAX(order_index), -1) + 1 FROM scenes WHERE project_id = ?1",
        params![project_id],
        |row| row.get(0),
    )?;
    Ok(value)
}

pub fn next_shot_order(conn: &Connection, project_id: &str) -> AppResult<i64> {
    let value: i64 = conn.query_row(
        "SELECT COALESCE(MAX(order_index), -1) + 1 FROM shots WHERE project_id = ?1",
        params![project_id],
        |row| row.get(0),
    )?;
    Ok(value)
}

pub fn find_scene_by_title(
    conn: &Connection,
    project_id: &str,
    title: &str,
) -> AppResult<Option<Scene>> {
    let sql = format!(
        "SELECT {SCENE_COLUMNS} FROM scenes WHERE project_id = ?1 AND title = ?2 LIMIT 1"
    );
    let scene = conn
        .query_row(&sql, params![project_id, title], row_to_scene)
        .optional()?;
    Ok(scene)
}

pub fn insert_scene(conn: &Connection, scene: &Scene) -> AppResult<()> {
    conn.execute(
        "INSERT INTO scenes (id, project_id, title, summary, order_index, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            scene.id,
            scene.project_id,
            scene.title,
            scene.summary,
            scene.order_index,
            scene.created_at,
            scene.updated_at,
        ],
    )?;
    Ok(())
}

pub fn update_scene(conn: &Connection, id: &str, title: &str, summary: &str) -> AppResult<()> {
    let changed = conn.execute(
        "UPDATE scenes SET title = ?2, summary = ?3, updated_at = ?4 WHERE id = ?1",
        params![id, title, summary, now_iso()],
    )?;
    if changed == 0 {
        return Err(AppError::NotFound(format!("场景 {id}")));
    }
    Ok(())
}

pub fn delete_scene(conn: &Connection, id: &str) -> AppResult<()> {
    let changed = conn.execute("DELETE FROM scenes WHERE id = ?1", params![id])?;
    if changed == 0 {
        return Err(AppError::NotFound(format!("场景 {id}")));
    }
    Ok(())
}

pub fn insert_shot(conn: &Connection, shot: &Shot) -> AppResult<()> {
    conn.execute(
        "INSERT INTO shots (id, project_id, scene_id, title, prompt, negative_prompt, duration_seconds, aspect_ratio, model, status, output_asset_id, order_index, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
        params![
            shot.id,
            shot.project_id,
            shot.scene_id,
            shot.title,
            shot.prompt,
            shot.negative_prompt,
            shot.duration_seconds,
            shot.aspect_ratio,
            shot.model,
            shot.status,
            shot.output_asset_id,
            shot.order_index,
            shot.created_at,
            shot.updated_at,
        ],
    )?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub fn update_shot(
    conn: &Connection,
    id: &str,
    scene_id: Option<&str>,
    title: &str,
    prompt: &str,
    negative_prompt: &str,
    duration_seconds: f64,
    aspect_ratio: &str,
    model: &str,
    status: &str,
) -> AppResult<()> {
    let changed = conn.execute(
        "UPDATE shots SET scene_id = ?2, title = ?3, prompt = ?4, negative_prompt = ?5, duration_seconds = ?6, aspect_ratio = ?7, model = ?8, status = ?9, updated_at = ?10 WHERE id = ?1",
        params![
            id,
            scene_id,
            title,
            prompt,
            negative_prompt,
            duration_seconds,
            aspect_ratio,
            model,
            status,
            now_iso()
        ],
    )?;
    if changed == 0 {
        return Err(AppError::NotFound(format!("镜头 {id}")));
    }
    Ok(())
}

pub fn delete_shot(conn: &Connection, id: &str) -> AppResult<()> {
    let changed = conn.execute("DELETE FROM shots WHERE id = ?1", params![id])?;
    if changed == 0 {
        return Err(AppError::NotFound(format!("镜头 {id}")));
    }
    Ok(())
}
