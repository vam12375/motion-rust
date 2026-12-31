use std::collections::HashMap;

use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::project::model::validate_aspect_ratio;
use crate::storyboard::model::{
    Scene, SceneInput, Shot, ShotInput, Storyboard, default_aspect_ratio, default_duration,
    default_model,
};
use crate::storyboard::repository;
use crate::util::{new_id, now_iso, project_root};

const MAX_TITLE_CHARS: usize = 120;
const MAX_PROMPT_CHARS: usize = 4000;

fn validate_scene_input(input: &SceneInput) -> AppResult<(String, String)> {
    let title = input.title.trim().to_string();
    if title.is_empty() {
        return Err(AppError::Validation("场景标题不能为空".into()));
    }
    if title.chars().count() > MAX_TITLE_CHARS {
        return Err(AppError::Validation("场景标题过长".into()));
    }
    let summary = input.summary.trim().to_string();
    if summary.chars().count() > MAX_PROMPT_CHARS {
        return Err(AppError::Validation("场景描述过长".into()));
    }
    Ok((title, summary))
}

fn validate_shot_input(input: &ShotInput) -> AppResult<()> {
    if input.title.chars().count() > MAX_TITLE_CHARS {
        return Err(AppError::Validation("镜头标题过长".into()));
    }
    if input.prompt.chars().count() > MAX_PROMPT_CHARS {
        return Err(AppError::Validation("提示词不能超过 4000 个字符".into()));
    }
    if input.negative_prompt.chars().count() > MAX_PROMPT_CHARS {
        return Err(AppError::Validation("负向提示词不能超过 4000 个字符".into()));
    }
    if !input.duration_seconds.is_finite() || !(1.0..=60.0).contains(&input.duration_seconds) {
        return Err(AppError::Validation("镜头时长需在 1–60 秒之间".into()));
    }
    validate_aspect_ratio(&input.aspect_ratio)?;
    if input.model.trim().is_empty() {
        return Err(AppError::Validation("模型不能为空".into()));
    }
    Ok(())
}

fn ensure_scene_exists(conn: &Connection, scene_id: &str, project_id: &str) -> AppResult<()> {
    let scene = repository::get_scene(conn, scene_id)?;
    if scene.project_id != project_id {
        return Err(AppError::Validation("场景不属于当前项目".into()));
    }
    Ok(())
}

pub fn load(conn: &Connection, project_id: &str) -> AppResult<Storyboard> {
    project_root(conn, project_id)?;
    Ok(Storyboard {
        scenes: repository::list_scenes(conn, project_id)?,
        shots: repository::list_shots(conn, project_id)?,
    })
}

pub fn create_scene(conn: &Connection, project_id: &str, input: SceneInput) -> AppResult<Scene> {
    project_root(conn, project_id)?;
    let (title, summary) = validate_scene_input(&input)?;
    let now = now_iso();
    let scene = Scene {
        id: new_id(),
        project_id: project_id.to_string(),
        title,
        summary,
        order_index: repository::next_scene_order(conn, project_id)?,
        created_at: now.clone(),
        updated_at: now,
    };
    repository::insert_scene(conn, &scene)?;
    Ok(scene)
}

pub fn update_scene(conn: &Connection, id: &str, input: SceneInput) -> AppResult<Scene> {
    let existing = repository::get_scene(conn, id)?;
    let (title, summary) = validate_scene_input(&input)?;
    repository::update_scene(conn, id, &title, &summary)?;
    let mut scene = repository::get_scene(conn, id)?;
    scene.project_id = existing.project_id;
    Ok(scene)
}

pub fn delete_scene(conn: &Connection, id: &str) -> AppResult<()> {
    repository::delete_scene(conn, id)
}

pub fn create_shot(conn: &Connection, project_id: &str, input: ShotInput) -> AppResult<Shot> {
    project_root(conn, project_id)?;
    validate_shot_input(&input)?;
    if let Some(scene_id) = input.scene_id.as_deref() {
        ensure_scene_exists(conn, scene_id, project_id)?;
    }
    let now = now_iso();
    let shot = Shot {
        id: new_id(),
        project_id: project_id.to_string(),
        scene_id: input.scene_id.filter(|s| !s.is_empty()),
        title: input.title.trim().to_string(),
        prompt: input.prompt.trim().to_string(),
        negative_prompt: input.negative_prompt.trim().to_string(),
        duration_seconds: input.duration_seconds,
        aspect_ratio: input.aspect_ratio,
        model: input.model.trim().to_string(),
        status: input.status.unwrap_or_else(|| "draft".into()),
        output_asset_id: None,
        order_index: input
            .order_index
            .unwrap_or(repository::next_shot_order(conn, project_id)?),
        created_at: now.clone(),
        updated_at: now,
    };
    repository::insert_shot(conn, &shot)?;
    Ok(shot)
}

pub fn update_shot(conn: &Connection, id: &str, input: ShotInput) -> AppResult<Shot> {
    let existing = repository::get_shot(conn, id)?;
    validate_shot_input(&input)?;
    let scene_id = input.scene_id.filter(|s| !s.is_empty());
    if let Some(scene_id) = scene_id.as_deref() {
        ensure_scene_exists(conn, scene_id, &existing.project_id)?;
    }
    let status = input.status.unwrap_or(existing.status);
    repository::update_shot(
        conn,
        id,
        scene_id.as_deref(),
        input.title.trim(),
        input.prompt.trim(),
        input.negative_prompt.trim(),
        input.duration_seconds,
        &input.aspect_ratio,
        input.model.trim(),
        &status,
    )?;
    repository::get_shot(conn, id)
}

pub fn delete_shot(conn: &Connection, id: &str) -> AppResult<()> {
    repository::delete_shot(conn, id)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ShotTransferRow {
    #[serde(default)]
    title: String,
    #[serde(default)]
    prompt: String,
    #[serde(default)]
    negative_prompt: String,
    #[serde(default = "default_duration")]
    duration_seconds: f64,
    #[serde(default = "default_aspect_ratio")]
    aspect_ratio: String,
    #[serde(default = "default_model")]
    model: String,
    #[serde(default)]
    scene: String,
    #[serde(default)]
    status: String,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum JsonImport {
    Rows(Vec<ShotTransferRow>),
    Wrapped { shots: Vec<ShotTransferRow> },
}

fn find_or_create_scene_by_title(
    conn: &Connection,
    project_id: &str,
    title: &str,
) -> AppResult<Option<String>> {
    let trimmed = title.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if let Some(existing) = repository::find_scene_by_title(conn, project_id, trimmed)? {
        return Ok(Some(existing.id));
    }
    let scene = create_scene(
        conn,
        project_id,
        SceneInput {
            title: trimmed.to_string(),
            summary: String::new(),
        },
    )?;
    Ok(Some(scene.id))
}

pub fn import_shots(
    conn: &Connection,
    project_id: &str,
    format: &str,
    content: &str,
) -> AppResult<Vec<Shot>> {
    project_root(conn, project_id)?;
    let rows: Vec<ShotTransferRow> = match format {
        "json" => match serde_json::from_str::<JsonImport>(content) {
            Ok(JsonImport::Rows(rows)) => rows,
            Ok(JsonImport::Wrapped { shots }) => shots,
            Err(err) => {
                return Err(AppError::Validation(format!("JSON 解析失败：{err}")));
            }
        },
        "csv" => {
            let mut reader = csv::ReaderBuilder::new()
                .trim(csv::Trim::All)
                .flexible(true)
                .from_reader(content.trim_start_matches('\u{feff}').as_bytes());
            let mut rows = Vec::new();
            for (index, record) in reader.deserialize::<ShotTransferRow>().enumerate() {
                match record {
                    Ok(row) => rows.push(row),
                    Err(err) => {
                        return Err(AppError::Validation(format!(
                            "CSV 第 {} 行解析失败：{err}",
                            index + 2
                        )));
                    }
                }
            }
            rows
        }
        other => {
            return Err(AppError::Validation(format!(
                "不支持的导入格式：{other}"
            )));
        }
    };

    if rows.is_empty() {
        return Err(AppError::Validation("没有可导入的镜头".into()));
    }

    let mut created = Vec::new();
    for (index, row) in rows.into_iter().enumerate() {
        let scene_id = find_or_create_scene_by_title(conn, project_id, &row.scene)?;
        let input = ShotInput {
            scene_id,
            title: row.title,
            prompt: row.prompt,
            negative_prompt: row.negative_prompt,
            duration_seconds: row.duration_seconds,
            aspect_ratio: row.aspect_ratio,
            model: row.model,
            status: Some("draft".into()),
            order_index: None,
        };
        validate_shot_input(&input).map_err(|err| {
            AppError::Validation(format!("第 {} 条记录无效：{err}", index + 1))
        })?;
        created.push(create_shot(conn, project_id, input)?);
    }
    Ok(created)
}

pub fn export_shots(conn: &Connection, project_id: &str, format: &str) -> AppResult<String> {
    let scenes = repository::list_scenes(conn, project_id)?;
    let scene_titles: HashMap<String, String> = scenes
        .into_iter()
        .map(|scene| (scene.id, scene.title))
        .collect();
    let shots = repository::list_shots(conn, project_id)?;

    let rows: Vec<ShotTransferRow> = shots
        .into_iter()
        .map(|shot| ShotTransferRow {
            title: shot.title,
            prompt: shot.prompt,
            negative_prompt: shot.negative_prompt,
            duration_seconds: shot.duration_seconds,
            aspect_ratio: shot.aspect_ratio,
            model: shot.model,
            scene: shot
                .scene_id
                .and_then(|id| scene_titles.get(&id).cloned())
                .unwrap_or_default(),
            status: shot.status,
        })
        .collect();

    match format {
        "json" => serde_json::to_string_pretty(&rows)
            .map_err(|err| AppError::Internal(format!("导出 JSON 失败：{err}"))),
        "csv" => {
            let mut writer = csv::Writer::from_writer(Vec::new());
            for row in &rows {
                writer
                    .serialize(row)
                    .map_err(|err| AppError::Internal(format!("导出 CSV 失败：{err}")))?;
            }
            let bytes = writer
                .into_inner()
                .map_err(|err| AppError::Internal(format!("写入 CSV 失败：{err}")))?;
            String::from_utf8(bytes)
                .map_err(|err| AppError::Internal(format!("CSV 编码失败：{err}")))
        }
        other => Err(AppError::Validation(format!("不支持的导出格式：{other}"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::model::CreateProjectInput;
    use crate::project::service as project_service;
    use crate::storage::db::Db;
    use crate::util::new_id;

    fn setup() -> (Db, String, std::path::PathBuf) {
        let db = Db::open_in_memory().unwrap();
        let temp = std::env::temp_dir().join(format!("motion-rust-storyboard-{}", new_id()));
        std::fs::create_dir_all(&temp).unwrap();
        let project = db
            .with_conn(|conn| {
                project_service::create(
                    conn,
                    &temp,
                    CreateProjectInput {
                        name: "分镜测试".into(),
                        aspect_ratio: "16:9".into(),
                    },
                )
            })
            .unwrap();
        let root = std::path::PathBuf::from(&project.root_dir);
        (db, project.id, root)
    }

    #[test]
    fn scene_and_shot_crud_roundtrip() {
        let (db, project_id, root) = setup();
        db.with_conn(|conn| {
            let scene = create_scene(
                conn,
                &project_id,
                SceneInput {
                    title: "开场".into(),
                    summary: "城市夜景".into(),
                },
            )?;
            let shot = create_shot(
                conn,
                &project_id,
                ShotInput {
                    scene_id: Some(scene.id.clone()),
                    title: "镜头 1".into(),
                    prompt: "夜晚霓虹街道，缓慢推进".into(),
                    negative_prompt: String::new(),
                    duration_seconds: 5.0,
                    aspect_ratio: "16:9".into(),
                    model: "mock-video-v1".into(),
                    status: None,
                    order_index: None,
                },
            )?;
            assert_eq!(shot.status, "draft");
            let board = load(conn, &project_id)?;
            assert_eq!(board.scenes.len(), 1);
            assert_eq!(board.shots.len(), 1);

            let updated = update_shot(
                conn,
                &shot.id,
                ShotInput {
                    scene_id: None,
                    title: "镜头 1 改".into(),
                    prompt: "改为白天".into(),
                    negative_prompt: "模糊".into(),
                    duration_seconds: 8.0,
                    aspect_ratio: "9:16".into(),
                    model: "mock-video-v1".into(),
                    status: None,
                    order_index: None,
                },
            )?;
            assert_eq!(updated.title, "镜头 1 改");
            assert_eq!(updated.aspect_ratio, "9:16");
            assert!(updated.scene_id.is_none());

            delete_shot(conn, &shot.id)?;
            delete_scene(conn, &scene.id)?;
            let board = load(conn, &project_id)?;
            assert!(board.shots.is_empty());
            assert!(board.scenes.is_empty());
            Ok(())
        })
        .unwrap();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn imports_csv_and_json_and_exports() {
        let (db, project_id, root) = setup();
        let csv_content = "title,prompt,negativePrompt,durationSeconds,aspectRatio,model,scene\n\
镜头A,第一场提示词,,5,16:9,mock-video-v1,场景一\n\
镜头B,第二场提示词,模糊,8,9:16,mock-video-v1,场景一\n";
        let json_content = r#"[{"title":"镜头C","prompt":"JSON 提示词","durationSeconds":6,"aspectRatio":"1:1","model":"mock-video-v1","scene":"场景二"}]"#;

        db.with_conn(|conn| {
            let csv_shots = import_shots(conn, &project_id, "csv", csv_content)?;
            assert_eq!(csv_shots.len(), 2);
            assert_eq!(csv_shots[1].negative_prompt, "模糊");
            let json_shots = import_shots(conn, &project_id, "json", json_content)?;
            assert_eq!(json_shots.len(), 1);

            let board = load(conn, &project_id)?;
            assert_eq!(board.shots.len(), 3);
            assert_eq!(board.scenes.len(), 2);

            let csv_out = export_shots(conn, &project_id, "csv")?;
            assert!(csv_out.contains("镜头A"));
            assert!(csv_out.contains("场景一"));
            let json_out = export_shots(conn, &project_id, "json")?;
            assert!(json_out.contains("镜头C"));
            Ok(())
        })
        .unwrap();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn import_rejects_invalid_row() {
        let (db, project_id, root) = setup();
        let bad = r#"[{"title":"坏镜头","prompt":"x","durationSeconds":999,"aspectRatio":"16:9","model":"m"}]"#;
        let result = db.with_conn(|conn| import_shots(conn, &project_id, "json", bad));
        assert!(result.is_err());
        let _ = std::fs::remove_dir_all(&root);
    }
}
