use std::fs;
use std::path::{Component, Path, PathBuf};

use chrono::{SecondsFormat, Utc};
use rusqlite::{Connection, params};
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::project::model::{
    CreateProjectInput, Project, UpdateProjectInput, validate_aspect_ratio, validate_name,
};
use crate::project::repository;
use crate::project::transfer::NewFolder;
use crate::util::{sanitize_filename, validate_project_root};

fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub fn list(conn: &Connection) -> AppResult<Vec<Project>> {
    repository::list(conn)
}

pub fn get(conn: &Connection, id: &str) -> AppResult<Project> {
    let project = repository::get(conn, id)?;
    validate_project_root(Path::new(&project.root_dir), id)?;
    Ok(project)
}

pub fn create(
    conn: &Connection,
    projects_root: &Path,
    input: CreateProjectInput,
) -> AppResult<Project> {
    create_at(conn, projects_root, input, None)
}

fn custom_root(
    conn: &Connection,
    projects_root: &Path,
    parent: &Path,
    name: &str,
) -> AppResult<PathBuf> {
    if !parent.is_absolute()
        || parent.components().any(|c| c == Component::ParentDir)
        || !parent.is_dir()
        || parent.is_symlink()
    {
        return Err(AppError::Validation(
            "项目位置不可用，请重新选择文件夹".into(),
        ));
    }
    if sanitize_filename(name) != name {
        return Err(AppError::Validation(
            "请使用有效的文件夹名称作为项目名称，或恢复默认位置".into(),
        ));
    }
    let parent = parent.canonicalize()?;
    let root = parent.join(name);
    if root.try_exists()? {
        return Err(AppError::Validation(
            "该位置已存在同名文件或文件夹，请更改项目名称或选择其他位置".into(),
        ));
    }
    if parent.starts_with(projects_root.canonicalize()?)
        || repository::overlaps_project(conn, &root)?
    {
        return Err(AppError::Validation(
            "项目目录不能相互嵌套，请选择其他位置".into(),
        ));
    }
    Ok(root)
}

pub(crate) fn create_at(
    conn: &Connection,
    projects_root: &Path,
    input: CreateProjectInput,
    parent_dir: Option<&Path>,
) -> AppResult<Project> {
    let name = validate_name(&input.name)?;
    validate_aspect_ratio(&input.aspect_ratio)?;

    let id = Uuid::new_v4().to_string();
    let root_dir = match parent_dir {
        Some(parent) => custom_root(conn, projects_root, parent, &name)?,
        None => projects_root.join(&id),
    };
    let folder = NewFolder::create(root_dir.clone())?;
    fs::create_dir(root_dir.join("assets"))?;
    fs::create_dir(root_dir.join("exports"))?;
    if parent_dir.is_some() {
        // 自选目录按名称命名。用项目 ID 区分同一路径上后来换入的文件夹或磁盘。
        fs::File::create_new(root_dir.join(format!(".motion-rust-{id}")))?;
    }

    let now = now_iso();
    let project = Project {
        id,
        name,
        aspect_ratio: input.aspect_ratio,
        root_dir: root_dir
            .into_os_string()
            .into_string()
            .map_err(|_| AppError::Validation("项目位置包含不支持的字符".into()))?,
        created_at: now.clone(),
        updated_at: now,
        cover_asset_id: None,
    };

    let tx = conn.unchecked_transaction()?;
    repository::insert(&tx, &project)?;
    crate::canvas::repository::insert_canvas(&tx, &project.id, "画布 1")?;
    tx.commit()?;
    folder.finish();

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
        "SELECT COUNT(*) FROM generation_jobs WHERE project_id = ?1 AND status IN ('queued','submitting','running','downloading','cancel_requested','unknown')",
        params![id],
        |row| row.get(0),
    )?;
    if active_jobs > 0 {
        return Err(crate::error::AppError::Validation(format!(
            "该项目仍有 {active_jobs} 个未完成或待确认的生成任务，请先在任务中心处理后再删除"
        )));
    }

    // 只清理应用托管的 UUID 目录，自选位置保留在磁盘上。
    let root = Path::new(&project.root_dir);
    if root == projects_root.join(&project.id) && root.parent() == Some(projects_root) {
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
    fn custom_location_rejects_unsafe_paths_and_rolls_back_failed_creation() {
        let db = Db::open_in_memory().unwrap();
        let temp = temp_root();
        let root = temp.join("projects");
        fs::create_dir(&root).unwrap();
        db.with_conn(|conn| {
            let create_in = |parent: &Path, name: &str| {
                create_at(conn, &root, create_input(name, "16:9"), Some(parent))
            };
            for name in ["..", "../outside", "a/b", r"a\b", "/absolute"] {
                assert!(create_in(&temp, name).is_err());
            }
            assert!(create_in(Path::new("."), "relative").is_err());
            assert!(create_in(&temp.join("missing"), "no-parent").is_err());
            let created = create_in(&temp, "片头")?;
            let folder = Path::new(&created.root_dir);
            assert!(create_in(&folder.join("assets"), "嵌套").is_err());
            #[cfg(unix)]
            {
                std::os::unix::fs::symlink(&temp, folder.join("assets/imported"))?;
                assert!(get(conn, &created.id).is_err());
                assert!(crate::util::project_root(conn, &created.id).is_err());
                assert!(create_in(&folder.join("assets/imported"), "链接").is_err());
            }
            fs::rename(folder, temp.join("原文件夹"))?;
            fs::create_dir(folder)?;
            assert!(get(conn, &created.id).is_err());
            conn.execute_batch("CREATE TEMP TRIGGER fail_canvas BEFORE INSERT ON canvases BEGIN SELECT RAISE(ABORT, 'test'); END;")?;
            assert!(create_in(&temp, "失败").is_err());
            assert!(!temp.join("失败").exists());
            assert_eq!(list(conn)?.len(), 1);
            Ok(())
        }).unwrap();
        fs::remove_dir_all(temp).unwrap();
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

            conn.execute("UPDATE generation_jobs SET status = 'unknown' WHERE id = 'job-1'", [])?;
            assert!(delete(conn, &root, &created.id).is_err());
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
