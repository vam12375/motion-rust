use rusqlite::{Connection, OptionalExtension, params};

use crate::error::{AppError, AppResult};
use crate::project::model::Project;

const COLUMNS: &str = "id, name, aspect_ratio, root_dir, created_at, updated_at";

fn row_to_project(row: &rusqlite::Row<'_>) -> rusqlite::Result<Project> {
    Ok(Project {
        id: row.get(0)?,
        name: row.get(1)?,
        aspect_ratio: row.get(2)?,
        root_dir: row.get(3)?,
        created_at: row.get(4)?,
        updated_at: row.get(5)?,
        cover_asset_id: None,
    })
}

pub fn list(conn: &Connection) -> AppResult<Vec<Project>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {COLUMNS},
            (SELECT a.id FROM assets a WHERE a.project_id = projects.id
             AND a.thumbnail_path IS NOT NULL AND a.kind IN ('video','image')
             ORDER BY a.created_at DESC, a.rowid DESC LIMIT 1)
         FROM projects ORDER BY updated_at DESC, name ASC"
    ))?;
    let rows = stmt.query_map([], |row| {
        let mut project = row_to_project(row)?;
        project.cover_asset_id = row.get(6)?;
        Ok(project)
    })?;

    let mut projects = Vec::new();
    for row in rows {
        projects.push(row?);
    }
    Ok(projects)
}

pub(super) fn overlaps_project(conn: &Connection, path: &std::path::Path) -> AppResult<bool> {
    let mut stmt = conn.prepare("SELECT root_dir FROM projects")?;
    for root in stmt.query_map([], |row| row.get::<_, String>(0))? {
        let root = std::path::PathBuf::from(root?);
        if path.starts_with(&root) || root.starts_with(path) {
            return Ok(true);
        }
    }
    Ok(false)
}

pub fn find(conn: &Connection, id: &str) -> AppResult<Option<Project>> {
    let sql = format!("SELECT {COLUMNS} FROM projects WHERE id = ?1");
    let project = conn
        .query_row(&sql, params![id], row_to_project)
        .optional()?;
    Ok(project)
}

pub fn get(conn: &Connection, id: &str) -> AppResult<Project> {
    find(conn, id)?.ok_or_else(|| AppError::ProjectNotFound(id.to_string()))
}

pub fn insert(conn: &Connection, project: &Project) -> AppResult<()> {
    conn.execute(
        "INSERT INTO projects (id, name, aspect_ratio, root_dir, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            project.id,
            project.name,
            project.aspect_ratio,
            project.root_dir,
            project.created_at,
            project.updated_at,
        ],
    )?;
    Ok(())
}

pub fn update(
    conn: &Connection,
    id: &str,
    name: &str,
    aspect_ratio: &str,
    updated_at: &str,
) -> AppResult<()> {
    let changed = conn.execute(
        "UPDATE projects SET name = ?2, aspect_ratio = ?3, updated_at = ?4 WHERE id = ?1",
        params![id, name, aspect_ratio, updated_at],
    )?;
    if changed == 0 {
        return Err(AppError::ProjectNotFound(id.to_string()));
    }
    Ok(())
}

pub fn delete(conn: &Connection, id: &str) -> AppResult<()> {
    let changed = conn.execute("DELETE FROM projects WHERE id = ?1", params![id])?;
    if changed == 0 {
        return Err(AppError::ProjectNotFound(id.to_string()));
    }
    Ok(())
}
