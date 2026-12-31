use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;

use base64::Engine as _;
use rusqlite::{Connection, params};
use sha2::{Digest, Sha256};

use crate::assets::model::{Asset, UpdateAssetInput};
use crate::assets::repository::{self, AssetRow};
use crate::error::{AppError, AppResult};
use crate::media::ffmpeg::{self, MediaInfo};
use crate::util::{new_id, now_iso, project_root, resolve_relative};

fn to_relative(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

type ThumbnailCache = Mutex<HashMap<(String, u128), String>>;

fn thumbnail_cache() -> &'static ThumbnailCache {
    static CACHE: OnceLock<ThumbnailCache> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 读取缩略图并编码为 data URL；按（路径, mtime）缓存，避免列表刷新时反复读盘编码。
fn read_thumbnail_data_url(root: &Path, relative: &str) -> Option<String> {
    let path = root.join(relative);
    let modified = fs::metadata(&path)
        .ok()?
        .modified()
        .ok()?
        .duration_since(SystemTime::UNIX_EPOCH)
        .ok()?
        .as_nanos();
    let key = (path.to_string_lossy().into_owned(), modified);
    if let Ok(cache) = thumbnail_cache().lock()
        && let Some(hit) = cache.get(&key)
    {
        return Some(hit.clone());
    }
    let bytes = fs::read(&path).ok()?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    let url = format!("data:image/jpeg;base64,{encoded}");
    if let Ok(mut cache) = thumbnail_cache().lock() {
        if cache.len() > 2000 {
            cache.clear();
        }
        cache.insert(key, url.clone());
    }
    Some(url)
}

fn enrich_with_thumbnail(row: AssetRow, root: &Path, include_thumbnail: bool) -> Asset {
    let absolute_path = root.join(&row.relative_path).to_string_lossy().into_owned();
    let thumbnail_data_url = if include_thumbnail {
        row.thumbnail_path
            .as_deref()
            .and_then(|relative| read_thumbnail_data_url(root, relative))
    } else {
        None
    };
    Asset {
        id: row.id,
        project_id: row.project_id,
        name: row.name,
        kind: row.kind,
        relative_path: row.relative_path,
        content_hash: row.content_hash,
        thumbnail_path: row.thumbnail_path,
        media_info: row.media_info,
        tags: row.tags,
        group_name: row.group_name,
        favorite: row.favorite,
        source: row.source,
        job_id: row.job_id,
        created_at: row.created_at,
        updated_at: row.updated_at,
        absolute_path,
        thumbnail_data_url,
    }
}

fn enrich(row: AssetRow, root: &Path) -> Asset {
    enrich_with_thumbnail(row, root, true)
}

fn hash_file(path: &Path) -> AppResult<String> {
    let mut file = fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// 探测媒体信息并按需生成缩略图。FFmpeg/ffprobe 不可用时降级为空信息而不阻断导入。
fn inspect_media(
    root: &Path,
    asset_id: &str,
    kind: &str,
    absolute_path: &Path,
) -> (MediaInfo, Option<String>) {
    let info = match kind {
        "video" | "audio" | "image" => ffmpeg::probe_file(absolute_path).unwrap_or_default(),
        _ => MediaInfo::default(),
    };

    let thumbnail_rel = if matches!(kind, "video" | "image") {
        let thumb_output = root
            .join("assets")
            .join("thumbnails")
            .join(format!("{asset_id}.jpg"));
        match ffmpeg::make_thumbnail(absolute_path, &thumb_output, 320) {
            Ok(()) => Some(to_relative(root, &thumb_output)),
            Err(_) => None,
        }
    } else {
        None
    };

    (info, thumbnail_rel)
}

/// 素材列表默认不携带 Base64 缩略图，由前端按需通过 `asset_thumbnail` 懒加载。
pub fn list(conn: &Connection, project_id: &str) -> AppResult<Vec<Asset>> {
    let root = project_root(conn, project_id)?;
    let rows = repository::list(conn, project_id)?;
    Ok(rows
        .into_iter()
        .map(|row| enrich_with_thumbnail(row, &root, false))
        .collect())
}

/// 单独读取某个素材的缩略图 data URL（带缓存）。
pub fn thumbnail_data_url(conn: &Connection, id: &str) -> AppResult<Option<String>> {
    let row = repository::get(conn, id)?;
    let root = project_root(conn, &row.project_id)?;
    Ok(row
        .thumbnail_path
        .as_deref()
        .and_then(|relative| read_thumbnail_data_url(&root, relative)))
}

pub fn get(conn: &Connection, id: &str) -> AppResult<Asset> {
    let row = repository::get(conn, id)?;
    let root = project_root(conn, &row.project_id)?;
    Ok(enrich(row, &root))
}

/// 文件拷贝、哈希、ffprobe 与缩略图生成等重 I/O 放在数据库锁之外执行。
pub fn prepare_import(
    root: &Path,
    project_id: &str,
    source_paths: Vec<String>,
) -> AppResult<Vec<AssetRow>> {
    if source_paths.is_empty() {
        return Err(AppError::Validation("请选择至少一个素材文件".into()));
    }
    let imported_dir = root.join("assets").join("imported");
    fs::create_dir_all(&imported_dir)?;

    let mut rows = Vec::with_capacity(source_paths.len());
    for source in source_paths {
        let source_path = PathBuf::from(&source);
        if !source_path.is_file() {
            return Err(AppError::Validation(format!("文件不存在：{source}")));
        }

        let file_name = source_path
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "asset".into());
        let kind = repository::kind_from_name(&file_name).to_string();
        let id = new_id();
        let safe_name = repository::safe_file_name(&file_name);
        let dest_path = imported_dir.join(format!("{}_{}", &id[..8], safe_name));
        fs::copy(&source_path, &dest_path)?;

        let now = now_iso();
        let content_hash = hash_file(&dest_path)?;
        let (media_info, thumbnail_path) = inspect_media(root, &id, &kind, &dest_path);

        rows.push(AssetRow {
            id,
            project_id: project_id.to_string(),
            name: repository::display_name_from_path(&source_path),
            kind,
            relative_path: to_relative(root, &dest_path),
            content_hash,
            thumbnail_path,
            media_info,
            tags: Vec::new(),
            group_name: String::new(),
            favorite: false,
            source: "import".into(),
            job_id: None,
            created_at: now.clone(),
            updated_at: now,
        });
    }
    Ok(rows)
}

pub fn insert_prepared(
    conn: &Connection,
    root: &Path,
    rows: Vec<AssetRow>,
) -> AppResult<Vec<Asset>> {
    let mut imported = Vec::with_capacity(rows.len());
    for row in rows {
        repository::insert(conn, &row)?;
        imported.push(enrich(row, root));
    }
    Ok(imported)
}

pub fn import_files(
    conn: &Connection,
    project_id: &str,
    source_paths: Vec<String>,
) -> AppResult<Vec<Asset>> {
    let root = project_root(conn, project_id)?;
    let rows = prepare_import(&root, project_id, source_paths)?;
    insert_prepared(conn, &root, rows)
}

fn prepare_existing(
    root: &Path,
    project_id: &str,
    relative_path: &str,
    source: &str,
    job_id: Option<&str>,
    name_override: Option<&str>,
) -> AppResult<AssetRow> {
    let absolute = resolve_relative(root, relative_path)?;
    if !absolute.is_file() {
        return Err(AppError::Validation(format!(
            "生成的结果文件不存在：{relative_path}"
        )));
    }

    let id = new_id();
    let kind = repository::kind_from_name(relative_path).to_string();
    let (media_info, thumbnail_path) = inspect_media(root, &id, &kind, &absolute);
    let now = now_iso();
    let name = name_override
        .map(|s| s.to_string())
        .unwrap_or_else(|| repository::display_name_from_path(&absolute));

    Ok(AssetRow {
        id,
        project_id: project_id.to_string(),
        name,
        kind,
        relative_path: relative_path.to_string(),
        content_hash: hash_file(&absolute).unwrap_or_default(),
        thumbnail_path,
        media_info,
        tags: Vec::new(),
        group_name: String::new(),
        favorite: false,
        source: source.to_string(),
        job_id: job_id.map(|s| s.to_string()),
        created_at: now.clone(),
        updated_at: now,
    })
}

/// 可在阻塞线程中预先完成探测与缩略图生成，随后在数据库锁内只做插入。
pub fn prepare_generated(
    root: &Path,
    project_id: &str,
    job_id: &str,
    relative_path: &str,
) -> AppResult<AssetRow> {
    prepare_existing(
        root,
        project_id,
        relative_path,
        "generated",
        Some(job_id),
        None,
    )
}

pub fn insert_prepared_row(conn: &Connection, root: &Path, row: AssetRow) -> AppResult<Asset> {
    repository::insert(conn, &row)?;
    Ok(enrich(row, root))
}

fn register_existing(
    conn: &Connection,
    project_id: &str,
    relative_path: &str,
    source: &str,
    job_id: Option<&str>,
    name_override: Option<&str>,
) -> AppResult<Asset> {
    let root = project_root(conn, project_id)?;
    let row = prepare_existing(
        &root,
        project_id,
        relative_path,
        source,
        job_id,
        name_override,
    )?;
    insert_prepared_row(conn, &root, row)
}

pub fn register_generated(
    conn: &Connection,
    project_id: &str,
    job_id: &str,
    relative_path: &str,
) -> AppResult<Asset> {
    register_existing(
        conn,
        project_id,
        relative_path,
        "generated",
        Some(job_id),
        None,
    )
}

pub fn register_export(
    conn: &Connection,
    project_id: &str,
    relative_path: &str,
) -> AppResult<Asset> {
    register_existing(conn, project_id, relative_path, "export", None, None)
}

pub fn update(conn: &Connection, id: &str, input: UpdateAssetInput) -> AppResult<Asset> {
    let name = input.name.trim().to_string();
    if name.is_empty() {
        return Err(AppError::Validation("素材名称不能为空".into()));
    }
    if name.chars().count() > 120 {
        return Err(AppError::Validation("素材名称不能超过 120 个字符".into()));
    }
    let tags: Vec<String> = input
        .tags
        .into_iter()
        .map(|tag| tag.trim().to_string())
        .filter(|tag| !tag.is_empty())
        .take(20)
        .collect();
    repository::update(conn, id, &name, &tags)?;
    get(conn, id)
}

/// 同一批素材要么全部更新，要么保持原状。空字符串清除分组，None 表示不变。
pub fn organize(
    conn: &mut Connection,
    project_id: &str,
    ids: &[String],
    group_name: Option<&str>,
    favorite: Option<bool>,
) -> AppResult<()> {
    if ids.is_empty() || (group_name.is_none() && favorite.is_none()) {
        return Err(AppError::Validation("请先选择素材及操作".into()));
    }
    let group = group_name.map(str::trim);
    if group.is_some_and(|name| name.chars().count() > 40 || name.chars().any(char::is_control)) {
        return Err(AppError::Validation(
            "分组名最多 40 个字符，不能包含控制字符".into(),
        ));
    }
    let tx = conn.transaction()?;
    let now = crate::util::now_iso();
    for id in ids {
        let changed = tx.execute(
            "UPDATE assets SET group_name = COALESCE(?1, group_name), favorite = COALESCE(?2, favorite), updated_at = ?3
             WHERE id = ?4 AND project_id = ?5",
            params![group, favorite, now, id, project_id],
        )?;
        if changed != 1 {
            return Err(AppError::NotFound("所选素材已移除或不属于当前项目".into()));
        }
    }
    tx.commit()?;
    Ok(())
}

pub fn delete(conn: &Connection, id: &str) -> AppResult<()> {
    let row = repository::get(conn, id)?;
    let root = project_root(conn, &row.project_id)?;

    // 即使用户已移除画布节点，队列中的首帧仍须留到任务结束，以便派发与自动重试。
    let pending_reference: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM generation_jobs WHERE project_id = ?1
         AND status IN ('queued', 'submitting', 'running', 'downloading', 'cancel_requested', 'unknown')
         AND json_valid(params) AND json_extract(params, '$.referenceAssetId') = ?2)",
        params![row.project_id, id],
        |row| row.get(0),
    )?;
    if pending_reference {
        return Err(AppError::Validation(
            "该图片正作为未完成或待确认任务的首帧，请先在任务中心处理后再删除".into(),
        ));
    }
    let timeline_refs: i64 = conn.query_row(
        "SELECT COUNT(*) FROM timeline_clips WHERE project_id = ?1 AND asset_id = ?2",
        params![row.project_id, id],
        |row| row.get(0),
    )?;
    if timeline_refs > 0 {
        return Err(AppError::Validation(format!(
            "该素材正在时间线中被 {timeline_refs} 个片段使用，请先从时间线移除后再删除"
        )));
    }
    let escaped = id
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    let pattern = format!("%\"assetId\":\"{escaped}\"%");
    let canvas_refs: i64 = conn.query_row(
        "SELECT COUNT(*) FROM canvas_nodes WHERE project_id = ?1 AND data LIKE ?2 ESCAPE '\\'",
        params![row.project_id, pattern],
        |row| row.get(0),
    )?;
    if canvas_refs > 0 {
        return Err(AppError::Validation(
            "该素材正被画布节点引用，请先在画布中解除引用后再删除".into(),
        ));
    }

    repository::delete(conn, id)?;

    // 清理项目目录内的物理文件，失败不阻断记录删除。
    if let Ok(path) = resolve_relative(&root, &row.relative_path) {
        let _ = fs::remove_file(path);
    }
    if let Some(thumb) = row.thumbnail_path
        && let Ok(path) = resolve_relative(&root, &thumb)
    {
        let _ = fs::remove_file(path);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::model::CreateProjectInput;
    use crate::project::service as project_service;
    use crate::storage::db::Db;
    use crate::util::new_id;

    fn setup() -> (Db, String, PathBuf) {
        let db = Db::open_in_memory().unwrap();
        let temp = std::env::temp_dir().join(format!("motion-rust-assets-{}", new_id()));
        fs::create_dir_all(&temp).unwrap();
        let project = db
            .with_conn(|conn| {
                project_service::create(
                    conn,
                    &temp,
                    CreateProjectInput {
                        name: "素材测试".into(),
                        aspect_ratio: "16:9".into(),
                    },
                )
            })
            .unwrap();
        let root = PathBuf::from(project.root_dir.clone());
        (db, project.id, root)
    }

    #[test]
    fn imports_lists_updates_and_deletes_asset() {
        let (db, project_id, root) = setup();
        let temp_file = root.join("source-note.txt");
        fs::write(&temp_file, b"hello motion rust").unwrap();

        let asset = db
            .with_conn(|conn| {
                let imported =
                    import_files(conn, &project_id, vec![temp_file.to_string_lossy().into()])?;
                assert_eq!(imported.len(), 1);
                let asset = imported.into_iter().next().unwrap();
                assert_eq!(asset.kind, "other");
                assert!(Path::new(&asset.absolute_path).is_file());
                assert!(asset.relative_path.starts_with("assets/imported/"));

                let listed = list(conn, &project_id)?;
                assert_eq!(listed.len(), 1);

                let updated = update(
                    conn,
                    &asset.id,
                    UpdateAssetInput {
                        name: "脚本文档".into(),
                        tags: vec!["文本".into(), "  ".into()],
                    },
                )?;
                assert_eq!(updated.name, "脚本文档");
                assert_eq!(updated.tags, vec!["文本".to_string()]);
                Ok(asset)
            })
            .unwrap();

        db.with_conn(|conn| {
            // 被时间线引用时不允许删除
            conn.execute(
                "INSERT INTO timeline_clips (id, project_id, asset_id, track, start_time, duration, trim_start, transition, transition_duration, label, order_index, created_at, updated_at) VALUES ('clip-1', ?1, ?2, 'video', 0, 1, 0, 'none', 0, 'a', 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
                rusqlite::params![project_id, asset.id],
            )?;
            assert!(delete(conn, &asset.id).is_err());
            conn.execute("DELETE FROM timeline_clips WHERE id = 'clip-1'", [])?;

            delete(conn, &asset.id)?;
            assert!(list(conn, &project_id)?.is_empty());
            Ok(())
        })
        .unwrap();
        assert!(!Path::new(&asset.absolute_path).exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_missing_file() {
        let (db, project_id, root) = setup();
        let result = db.with_conn(|conn| {
            import_files(conn, &project_id, vec!["/definitely/not/here.mp4".into()])
        });
        assert!(result.is_err());
        let _ = fs::remove_dir_all(&root);
    }
}
