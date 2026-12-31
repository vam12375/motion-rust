use std::fs;
use std::path::Path;

use chrono::{SecondsFormat, Utc};
use rusqlite::{Connection, params};
use uuid::Uuid;

use crate::error::AppResult;
use crate::project::model::{
    CreateProjectInput, Project, UpdateProjectInput, validate_aspect_ratio, validate_name,
};
use crate::project::repository;

fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub fn list(conn: &Connection) -> AppResult<Vec<Project>> {
    repository::list(conn)
}

pub fn get(conn: &Connection, id: &str) -> AppResult<Project> {
    repository::get(conn, id)
}

pub fn create(
    conn: &Connection,
    projects_root: &Path,
    input: CreateProjectInput,
) -> AppResult<Project> {
    let name = validate_name(&input.name)?;
    validate_aspect_ratio(&input.aspect_ratio)?;

    let id = Uuid::new_v4().to_string();
    let root_dir = projects_root.join(&id);
    fs::create_dir_all(root_dir.join("assets"))?;
    fs::create_dir_all(root_dir.join("exports"))?;

    let now = now_iso();
    let project = Project {
        id,
        name,
        aspect_ratio: input.aspect_ratio,
        root_dir: root_dir.to_string_lossy().into_owned(),
        created_at: now.clone(),
        updated_at: now,
        cover_asset_id: None,
    };

    if let Err(err) = repository::insert(conn, &project) {
        // 入库失败时清理刚创建的项目目录，避免残留孤儿文件夹。
        let _ = fs::remove_dir_all(&root_dir);
        return Err(err);
    }
    // 每个新项目自动带一个默认画布。
    crate::canvas::repository::insert_canvas(conn, &project.id, "画布 1")?;

    Ok(project)
}

pub fn update(conn: &Connection, id: &str, input: UpdateProjectInput) -> AppResult<Project> {
    let name = validate_name(&input.name)?;
    validate_aspect_ratio(&input.aspect_ratio)?;

    repository::update(conn, id, &name, &input.aspect_ratio, &now_iso())?;
    repository::get(conn, id)
}

pub fn delete(conn: &Connection, projects_root: &Path, id: &str) -> AppResult<()> {
    let project = repository::get(conn, id)?;

    let active_jobs: i64 = conn.query_row(
        "SELECT COUNT(*) FROM generation_jobs WHERE project_id = ?1 AND status IN ('queued','submitting','running','downloading','cancel_requested')",
        params![id],
        |row| row.get(0),
    )?;
    if active_jobs > 0 {
        return Err(crate::error::AppError::Validation(format!(
            "该项目仍有 {active_jobs} 个排队或运行中的生成任务，请先暂停派发、取消任务或等待完成后再删除"
        )));
    }

    // 只清理由应用托管在 projects_root 下的目录，避免误删外部路径。
    let root = Path::new(&project.root_dir);
    if root.starts_with(projects_root) && root != projects_root {
        match fs::remove_dir_all(root) {
            Ok(()) => {}
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(err) => return Err(err.into()),
        }
    }

    repository::delete(conn, id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::db::Db;

    fn temp_root() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("motion-rust-test-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn create_input(name: &str, ratio: &str) -> CreateProjectInput {
        CreateProjectInput {
            name: name.into(),
            aspect_ratio: ratio.into(),
        }
    }

    #[test]
    fn create_list_update_delete_roundtrip() {
        let db = Db::open_in_memory().unwrap();
        let root = temp_root();

        db.with_conn(|conn| {
            let created = create(conn, &root, create_input("  短剧项目  ", "9:16"))?;
            assert_eq!(created.name, "短剧项目");
            assert_eq!(created.aspect_ratio, "9:16");
            assert!(Path::new(&created.root_dir).join("assets").is_dir());
            assert!(Path::new(&created.root_dir).join("exports").is_dir());

            let listed = list(conn)?;
            assert_eq!(listed.len(), 1);
            assert_eq!(listed[0].id, created.id);
            assert_eq!(listed[0].cover_asset_id, None);
            conn.execute(
                "INSERT INTO assets (id, project_id, name, kind, relative_path, thumbnail_path, created_at, updated_at)
                 VALUES ('a', ?1, 'a', 'image', 'a.png', 'a.jpg', '2026-01-01', '2026-01-01'),
                        ('b', ?1, 'b', 'video', 'b.mp4', 'b.jpg', '2026-01-02', '2026-01-02'),
                        ('c', ?1, 'c', 'audio', 'c.mp3', NULL, '2026-01-03', '2026-01-03')",
                params![created.id],
            )?;
            assert_eq!(list(conn)?[0].cover_asset_id.as_deref(), Some("b"));

            let updated = update(
                conn,
                &created.id,
                UpdateProjectInput {
                    name: "改名项目".into(),
                    aspect_ratio: "16:9".into(),
                },
            )?;
            assert_eq!(updated.name, "改名项目");
            assert_eq!(updated.aspect_ratio, "16:9");
            assert_eq!(updated.created_at, created.created_at);

            delete(conn, &root, &created.id)?;
            assert!(list(conn)?.is_empty());
            assert!(!Path::new(&created.root_dir).exists());
            Ok(())
        })
        .unwrap();

        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn refuses_delete_while_jobs_are_active() {
        let db = Db::open_in_memory().unwrap();
        let root = temp_root();
        db.with_conn(|conn| {
            let created = create(conn, &root, create_input("任务中项目", "16:9"))?;
            conn.execute(
                "INSERT INTO generation_jobs (id, project_id, provider_id, model, prompt, params, status, created_at, updated_at) VALUES ('job-1', ?1, 'tokon', 'm', 'p', '{}', 'running', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
                params![created.id],
            )?;
            let err = delete(conn, &root, &created.id).unwrap_err();
            assert!(err.to_string().contains("生成任务"));
            assert!(Path::new(&created.root_dir).is_dir());

            conn.execute("UPDATE generation_jobs SET status = 'succeeded' WHERE id = 'job-1'", [])?;
            delete(conn, &root, &created.id)?;
            Ok(())
        })
        .unwrap();
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn rejects_invalid_input() {
        let db = Db::open_in_memory().unwrap();
        let root = temp_root();

        db.with_conn(|conn| {
            assert!(create(conn, &root, create_input("   ", "16:9")).is_err());
            assert!(create(conn, &root, create_input("ok", "100:1")).is_err());
            assert!(list(conn)?.is_empty());
            Ok(())
        })
        .unwrap();

        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn missing_project_returns_not_found() {
        let db = Db::open_in_memory().unwrap();
        let root = temp_root();

        db.with_conn(|conn| {
            let err = get(conn, "missing").unwrap_err();
            assert!(matches!(err, crate::error::AppError::ProjectNotFound(_)));

            let err = delete(conn, &root, "missing").unwrap_err();
            assert!(matches!(err, crate::error::AppError::ProjectNotFound(_)));
            Ok(())
        })
        .unwrap();

        fs::remove_dir_all(&root).unwrap();
    }
}
