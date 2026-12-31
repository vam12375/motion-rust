use rusqlite::Connection;

use crate::batch::model::{
    Batch, BatchCounts, BatchCreateInput, BatchDetail, BatchParams, BatchSummary, PromptLine,
    ShotsBatchInput,
};
use crate::batch::repository;
use crate::error::{AppError, AppResult};
use crate::project::model::validate_aspect_ratio;
use crate::providers::registry;
use crate::providers::types::GenerationRequest;
use crate::queue::model::NewJob;
use crate::queue::repository as queue_repo;
use crate::storyboard::repository as storyboard_repo;
use crate::util::{new_id, now_iso, project_root};

const MAX_EXPANDED_JOBS: usize = 500;
const MAX_COPIES_PER_LINE: i64 = 20;
const MAX_PROMPT_LINES: usize = 200;

fn validate_params(params: &BatchParams) -> AppResult<()> {
    if !params.duration_seconds.is_finite() || !(1.0..=60.0).contains(&params.duration_seconds) {
        return Err(AppError::Validation("时长需在 1–60 秒之间".into()));
    }
    validate_aspect_ratio(&params.aspect_ratio)?;
    Ok(())
}

fn resolve_provider_and_model(
    provider_id: Option<&str>,
    model: Option<&str>,
) -> AppResult<(String, String, crate::providers::ModelCapability)> {
    let (default_provider, _) = registry::default_provider_and_model();
    let provider_id = provider_id
        .map(str::trim)
        .map(str::to_string)
        .unwrap_or(default_provider);
    if provider_id.is_empty() {
        return Err(AppError::Validation(
            "尚未配置模型服务商：请先在「设置 → 模型连接」填写 Base URL、API Key 与视频模型".into(),
        ));
    }
    let provider = registry::get(&provider_id)
        .ok_or_else(|| AppError::Validation(format!("未知服务商：{provider_id}")))?;
    let info = provider.info();
    let model_id = model
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| info.models.first().map(|entry| entry.id.clone()))
        .unwrap_or_default();
    if model_id.is_empty() {
        return Err(AppError::Validation(format!(
            "服务商「{}」尚未配置视频模型，请先到设置页配置",
            info.display_name
        )));
    }
    let capability = info
        .models
        .into_iter()
        .find(|item| item.id == model_id)
        .ok_or_else(|| {
            AppError::Validation(format!(
                "服务商「{}」不支持模型 {model_id}",
                info.display_name
            ))
        })?;
    Ok((provider_id, model_id, capability))
}

fn estimate_batch_cost(
    provider_id: &str,
    model: &str,
    project_id: &str,
    root: &std::path::Path,
    prompts: &[(String, String, f64, String)], // prompt, negative, duration, ratio
) -> f64 {
    let Some(provider) = registry::get(provider_id) else {
        return 0.0;
    };
    prompts
        .iter()
        .map(|(prompt, negative, duration, ratio)| {
            let request = GenerationRequest {
                job_id: String::new(),
                reference_image: None,
                project_id: project_id.to_string(),
                project_root: root.to_path_buf(),
                provider_id: provider_id.to_string(),
                model: model.to_string(),
                prompt: prompt.clone(),
                negative_prompt: negative.clone(),
                params: serde_json::json!({
                    "durationSeconds": duration,
                    "aspectRatio": ratio,
                }),
            };
            provider.estimate_cost(&request).unwrap_or(0.0)
        })
        .sum()
}

fn check_cost_limit(estimated_cost: f64, cost_limit: Option<f64>) -> AppResult<()> {
    if let Some(limit) = cost_limit {
        if !limit.is_finite() || limit < 0.0 {
            return Err(AppError::Validation("花费上限无效".into()));
        }
        if estimated_cost > limit + 1e-9 {
            return Err(AppError::Validation(format!(
                "预计花费 ${estimated_cost:.2} 超过本批上限 ${limit:.2}，请调整后重试"
            )));
        }
    }
    Ok(())
}

fn check_max_jobs(max_jobs: Option<i64>) -> AppResult<()> {
    if let Some(max) = max_jobs
        && !(1..=MAX_EXPANDED_JOBS as i64).contains(&max)
    {
        return Err(AppError::Validation(format!(
            "每批最大任务数需在 1–{MAX_EXPANDED_JOBS} 之间"
        )));
    }
    Ok(())
}

fn summarize_counts(conn: &Connection, batch: &Batch) -> AppResult<BatchCounts> {
    repository::counts_for_batch(conn, &batch.id)
}

fn decorate(batch: &mut Batch, counts: &BatchCounts) {
    batch.status = counts.derived_status().to_string();
}

pub fn list(conn: &Connection, project_id: &str) -> AppResult<Vec<BatchSummary>> {
    project_root(conn, project_id)?;
    let batches = repository::list_batches(conn, project_id)?;
    let mut out = Vec::with_capacity(batches.len());
    for mut batch in batches {
        let counts = summarize_counts(conn, &batch)?;
        decorate(&mut batch, &counts);
        out.push(BatchSummary { batch, counts });
    }
    Ok(out)
}

pub fn detail(conn: &Connection, batch_id: &str) -> AppResult<BatchDetail> {
    let mut batch = repository::get_batch(conn, batch_id)?;
    let counts = summarize_counts(conn, &batch)?;
    decorate(&mut batch, &counts);
    let jobs = repository::list_batch_jobs(conn, batch_id)?;
    Ok(BatchDetail {
        batch,
        counts,
        jobs,
    })
}

pub fn create(
    conn: &mut Connection,
    project_id: &str,
    input: BatchCreateInput,
) -> AppResult<BatchDetail> {
    let root = project_root(conn, project_id)?;
    let name = input.name.trim().to_string();
    if name.is_empty() {
        return Err(AppError::Validation("批次名称不能为空".into()));
    }
    if name.chars().count() > 120 {
        return Err(AppError::Validation("批次名称不能超过 120 个字符".into()));
    }
    if input.prompt_lines.is_empty() {
        return Err(AppError::Validation("请至少填写一行提示词".into()));
    }
    if input.prompt_lines.len() > MAX_PROMPT_LINES {
        return Err(AppError::Validation(format!(
            "提示词行数不能超过 {MAX_PROMPT_LINES} 行"
        )));
    }
    validate_params(&input.params)?;
    check_max_jobs(input.max_jobs)?;

    let (provider_id, model, capability) =
        resolve_provider_and_model(input.provider_id.as_deref(), input.model.as_deref())?;
    if !capability
        .aspect_ratios
        .iter()
        .any(|ratio| ratio == &input.params.aspect_ratio)
    {
        return Err(AppError::Validation(format!(
            "模型 {model} 不支持画幅 {}",
            input.params.aspect_ratio
        )));
    }

    // 展开提示词行 × 份数
    struct ExpandedJob {
        prompt: String,
        negative_prompt: String,
        shot_id: Option<String>,
        canvas_node_id: Option<String>,
        reference_asset_id: Option<String>,
        duration_seconds: f64,
        aspect_ratio: String,
    }
    let mut expanded: Vec<ExpandedJob> = Vec::new();
    for line in &input.prompt_lines {
        let prompt = line.prompt.trim().to_string();
        if prompt.is_empty() {
            return Err(AppError::Validation("提示词不能为空行".into()));
        }
        if !(1..=MAX_COPIES_PER_LINE).contains(&line.copies) {
            return Err(AppError::Validation(format!(
                "每行生成份数需在 1–{MAX_COPIES_PER_LINE} 之间"
            )));
        }
        let duration = line
            .duration_seconds
            .filter(|d| d.is_finite() && *d > 0.0)
            .unwrap_or(input.params.duration_seconds);
        if !(1.0..=60.0).contains(&duration) {
            return Err(AppError::Validation("时长需在 1–60 秒之间".into()));
        }
        let canvas_node_id = line.canvas_node_id.clone().filter(|s| !s.is_empty());
        if let Some(id) = line.reference_asset_id.as_deref() {
            if !capability.supports_image_to_video {
                return Err(AppError::Validation(format!(
                    "模型 {model} 当前接口不支持首帧图片，请切换到 Seedance 兼容接口"
                )));
            }
            crate::providers::reference::resolve(conn, project_id, &root, id)?;
        }
        for _ in 0..line.copies {
            expanded.push(ExpandedJob {
                prompt: prompt.clone(),
                negative_prompt: line.negative_prompt.trim().to_string(),
                shot_id: line.shot_id.clone().filter(|s| !s.is_empty()),
                canvas_node_id: canvas_node_id.clone(),
                reference_asset_id: line.reference_asset_id.clone(),
                duration_seconds: duration,
                aspect_ratio: input.params.aspect_ratio.clone(),
            });
        }
    }

    if let Some(max) = input.max_jobs {
        expanded.truncate(max as usize);
    } else if expanded.len() > MAX_EXPANDED_JOBS {
        return Err(AppError::Validation(format!(
            "本批将展开为 {} 个任务，超过单批上限 {MAX_EXPANDED_JOBS}，请减少行数或设置每批最大任务数",
            expanded.len()
        )));
    }

    let prompts_for_cost: Vec<(String, String, f64, String)> = expanded
        .iter()
        .map(|item| {
            (
                item.prompt.clone(),
                item.negative_prompt.clone(),
                item.duration_seconds,
                item.aspect_ratio.clone(),
            )
        })
        .collect();
    let estimated_cost =
        estimate_batch_cost(&provider_id, &model, project_id, &root, &prompts_for_cost);
    check_cost_limit(estimated_cost, input.cost_limit)?;

    let mut new_jobs = Vec::with_capacity(expanded.len());
    for item in &expanded {
        let mut params = serde_json::json!({
            "durationSeconds": item.duration_seconds,
            "aspectRatio": item.aspect_ratio,
        });
        if let Some(id) = &item.reference_asset_id {
            params["referenceAssetId"] = serde_json::Value::String(id.clone());
        }
        new_jobs.push(NewJob {
            id: new_id(),
            project_id: project_id.to_string(),
            batch_id: None, // filled below after batch id creation
            shot_id: item.shot_id.clone(),
            canvas_node_id: item.canvas_node_id.clone(),
            provider_id: provider_id.clone(),
            model: model.clone(),
            prompt: item.prompt.clone(),
            negative_prompt: item.negative_prompt.clone(),
            params,
        });
    }

    let shot_ids: Vec<String> = input
        .prompt_lines
        .iter()
        .filter_map(|line: &PromptLine| line.shot_id.clone())
        .filter(|s| !s.is_empty())
        .collect();

    let params_json = serde_json::json!({
        "durationSeconds": input.params.duration_seconds,
        "aspectRatio": input.params.aspect_ratio,
    });

    // 先生成批次 id，再把 id 写进任务的 batch_id。
    let batch_id = new_id();
    for job in &mut new_jobs {
        job.batch_id = Some(batch_id.clone());
    }
    let now = now_iso();
    let batch = Batch {
        id: batch_id.clone(),
        project_id: project_id.to_string(),
        name,
        provider_id,
        model,
        params: params_json,
        total_jobs: new_jobs.len() as i64,
        max_jobs: input.max_jobs,
        cost_limit: input.cost_limit,
        estimated_cost,
        status: "queued".into(),
        created_at: now.clone(),
        updated_at: now,
    };
    let tx = conn.transaction()?;
    repository::insert_batch(&tx, &batch)?;
    for job in &new_jobs {
        queue_repo::insert_job(&tx, job)?;
    }
    for shot_id in &shot_ids {
        queue_repo::update_shot_status(&tx, shot_id, "queued", None)?;
    }
    tx.commit()?;

    detail(conn, &batch_id)
}

pub fn create_from_shots(
    conn: &mut Connection,
    project_id: &str,
    input: ShotsBatchInput,
) -> AppResult<BatchDetail> {
    let root = project_root(conn, project_id)?;
    let name = input.name.trim().to_string();
    if name.is_empty() {
        return Err(AppError::Validation("批次名称不能为空".into()));
    }
    if input.shot_ids.is_empty() {
        return Err(AppError::Validation("请选择至少一个镜头".into()));
    }
    check_max_jobs(input.max_jobs)?;

    let (provider_id, fallback_model, capability) =
        resolve_provider_and_model(input.provider_id.as_deref(), input.model.as_deref())?;

    let mut shots = Vec::new();
    for shot_id in &input.shot_ids {
        let shot = storyboard_repo::get_shot(conn, shot_id)?;
        if shot.project_id != project_id {
            return Err(AppError::Validation("镜头不属于当前项目".into()));
        }
        shots.push(shot);
    }
    if let Some(max) = input.max_jobs {
        shots.truncate(max as usize);
    }

    let mut new_jobs = Vec::with_capacity(shots.len());
    let mut prompts_for_cost = Vec::with_capacity(shots.len());
    let mut shot_ids = Vec::with_capacity(shots.len());
    let chosen_model = fallback_model;

    for shot in &shots {
        let prompt = if shot.prompt.trim().is_empty() {
            shot.title.trim().to_string()
        } else {
            shot.prompt.trim().to_string()
        };
        if prompt.is_empty() {
            return Err(AppError::Validation(format!(
                "镜头「{}」没有提示词",
                shot.title
            )));
        }
        if !(1.0..=60.0).contains(&shot.duration_seconds) {
            return Err(AppError::Validation(format!(
                "镜头「{}」时长无效",
                shot.title
            )));
        }
        validate_aspect_ratio(&shot.aspect_ratio)?;
        if !capability
            .aspect_ratios
            .iter()
            .any(|ratio| ratio == &shot.aspect_ratio)
        {
            return Err(AppError::Validation(format!(
                "模型不支持画幅 {}",
                shot.aspect_ratio
            )));
        }
        if input
            .model
            .as_deref()
            .is_none_or(|model| model.trim().is_empty())
            && !shot.model.trim().is_empty()
            && shot.model != chosen_model
        {
            return Err(AppError::Validation(format!(
                "镜头「{}」的模型 {} 与所选供应商不匹配，请重新选择视频模型",
                shot.title, shot.model
            )));
        }
        prompts_for_cost.push((
            prompt.clone(),
            shot.negative_prompt.clone(),
            shot.duration_seconds,
            shot.aspect_ratio.clone(),
        ));
        shot_ids.push(shot.id.clone());
        new_jobs.push(NewJob {
            id: new_id(),
            project_id: project_id.to_string(),
            batch_id: None,
            shot_id: Some(shot.id.clone()),
            canvas_node_id: None,
            provider_id: provider_id.clone(),
            model: chosen_model.clone(),
            prompt,
            negative_prompt: shot.negative_prompt.clone(),
            params: serde_json::json!({
                "durationSeconds": shot.duration_seconds,
                "aspectRatio": shot.aspect_ratio,
            }),
        });
    }

    let estimated_cost = estimate_batch_cost(
        &provider_id,
        &chosen_model,
        project_id,
        &root,
        &prompts_for_cost,
    );
    check_cost_limit(estimated_cost, input.cost_limit)?;

    let batch_id = new_id();
    for job in &mut new_jobs {
        job.batch_id = Some(batch_id.clone());
    }
    let now = now_iso();
    let batch = Batch {
        id: batch_id.clone(),
        project_id: project_id.to_string(),
        name,
        provider_id,
        model: chosen_model,
        params: serde_json::json!({ "source": "storyboard" }),
        total_jobs: new_jobs.len() as i64,
        max_jobs: input.max_jobs,
        cost_limit: input.cost_limit,
        estimated_cost,
        status: "queued".into(),
        created_at: now.clone(),
        updated_at: now,
    };

    let tx = conn.transaction()?;
    repository::insert_batch(&tx, &batch)?;
    for job in &new_jobs {
        queue_repo::insert_job(&tx, job)?;
    }
    for shot_id in &shot_ids {
        queue_repo::update_shot_status(&tx, shot_id, "queued", None)?;
    }
    tx.commit()?;

    detail(conn, &batch_id)
}

pub fn cancel(conn: &Connection, batch_id: &str) -> AppResult<BatchDetail> {
    repository::get_batch(conn, batch_id)?;
    repository::cancel_batch(conn, batch_id)?;
    detail(conn, batch_id)
}

pub fn retry_failed(conn: &Connection, batch_id: &str) -> AppResult<BatchDetail> {
    repository::get_batch(conn, batch_id)?;
    repository::retry_failed_in_batch(conn, batch_id)?;
    detail(conn, batch_id)
}

pub fn delete(conn: &Connection, batch_id: &str) -> AppResult<String> {
    let batch = repository::get_batch(conn, batch_id)?;
    repository::delete_batch(conn, batch_id)?;
    Ok(batch.project_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::model::CreateProjectInput;
    use crate::project::service as project_service;
    use crate::storage::db::Db;
    use crate::storyboard::model::ShotInput;
    use crate::storyboard::service as storyboard_service;
    use crate::util::new_id;

    fn setup() -> (Db, String, std::path::PathBuf) {
        crate::providers::registry::register_mock_for_tests();
        let db = Db::open_in_memory().unwrap();
        let temp = std::env::temp_dir().join(format!("motion-rust-batch-{}", new_id()));
        std::fs::create_dir_all(&temp).unwrap();
        let project = db
            .with_conn(|conn| {
                project_service::create(
                    conn,
                    &temp,
                    CreateProjectInput {
                        name: "批次测试".into(),
                        aspect_ratio: "16:9".into(),
                    },
                )
            })
            .unwrap();
        let root = std::path::PathBuf::from(&project.root_dir);
        (db, project.id, root)
    }

    fn input() -> BatchCreateInput {
        BatchCreateInput {
            name: "夜景批次".into(),
            provider_id: Some("mock".into()),
            model: Some("mock-video-v1".into()),
            prompt_lines: vec![
                PromptLine {
                    prompt: "霓虹街道".into(),
                    copies: 2,
                    shot_id: None,
                    negative_prompt: String::new(),
                    duration_seconds: None,
                    canvas_node_id: None,
                    reference_asset_id: None,
                },
                PromptLine {
                    prompt: "雨后车站".into(),
                    copies: 1,
                    shot_id: None,
                    negative_prompt: "模糊".into(),
                    duration_seconds: Some(3.0),
                    canvas_node_id: None,
                    reference_asset_id: None,
                },
            ],
            params: BatchParams::default(),
            max_jobs: None,
            cost_limit: None,
        }
    }

    #[test]
    fn creates_batch_with_expanded_jobs_and_truncates_max_jobs() {
        let (db, project_id, root) = setup();
        let detail = db
            .with_conn(|conn| create(conn, &project_id, input()))
            .unwrap();
        assert_eq!(detail.batch.total_jobs, 3);
        assert_eq!(detail.jobs.len(), 3);
        assert_eq!(detail.counts.queued, 3);
        assert_eq!(detail.batch.estimated_cost, 0.0);

        let mut capped = input();
        capped.name = "截断批次".into();
        capped.max_jobs = Some(2);
        let detail = db
            .with_conn(|conn| create(conn, &project_id, capped))
            .unwrap();
        assert_eq!(detail.jobs.len(), 2);

        let mut bad = input();
        bad.prompt_lines[0].prompt = "   ".into();
        assert!(db.with_conn(|conn| create(conn, &project_id, bad)).is_err());

        let mut bad_limit = input();
        bad_limit.cost_limit = Some(-1.0);
        assert!(
            db.with_conn(|conn| create(conn, &project_id, bad_limit))
                .is_err()
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn batch_recovery_skips_uncertain_jobs_and_keeps_remote_ids() {
        let (db, project_id, root) = setup();
        db.with_conn(|conn| {
            let created = create(conn, &project_id, input())?;
            let batch_id = &created.batch.id;
            let unknown = &created.jobs[0].id;
            let accepted = &created.jobs[1].id;
            queue_repo::mark_submitting(conn, unknown)?;
            queue_repo::mark_unknown(conn, unknown, "提交响应中断")?;
            queue_repo::mark_submitting(conn, accepted)?;
            queue_repo::mark_running(conn, accepted, "remote-1")?;
            queue_repo::mark_failed(conn, accepted, "network", "查询失败")?;

            let stopped = cancel(conn, batch_id)?;
            assert_eq!(stopped.batch.status, "unknown");
            assert_eq!(stopped.counts.total(), 3);
            assert_eq!(stopped.counts.unknown, 1);
            assert_eq!(stopped.counts.failed, 1);
            assert_eq!(stopped.counts.canceled, 1);
            assert_eq!(stopped.counts.retryable, 2);
            assert_eq!(stopped.jobs.iter().filter(|job| job.can_retry).count(), 2);

            let resumed = retry_failed(conn, batch_id)?;
            assert_eq!(resumed.counts.unknown, 1);
            assert_eq!(resumed.counts.active, 1);
            assert_eq!(resumed.counts.queued, 1);
            assert_eq!(resumed.counts.retryable, 0);
            assert_eq!(resumed.jobs[0].status, "unknown");
            assert_eq!(queue_repo::list_attempts(conn, unknown)?.len(), 1);
            assert_eq!(resumed.jobs[1].status, "running");
            assert_eq!(resumed.jobs[1].remote_task_id.as_deref(), Some("remote-1"));
            assert_eq!(resumed.jobs[2].status, "queued");
            Ok(())
        })
        .unwrap();
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn batch_deletion_protects_active_and_uncertain_jobs() {
        let (db, project_id, root) = setup();
        db.with_conn(|conn| {
            let created = create(conn, &project_id, input())?;
            let batch_id = &created.batch.id;
            cancel(conn, batch_id)?;
            for status in [
                "queued",
                "submitting",
                "running",
                "downloading",
                "cancel_requested",
                "unknown",
            ] {
                conn.execute(
                    "UPDATE generation_jobs SET status = ?1 WHERE id = ?2",
                    [status, &created.jobs[2].id],
                )?;
                assert!(matches!(
                    delete(conn, batch_id),
                    Err(AppError::Validation(_))
                ));
                assert_eq!(detail(conn, batch_id)?.jobs.len(), 3);
            }
            Ok(())
        })
        .unwrap();
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn deleting_batch_keeps_regeneration_source_and_its_attempt_history() {
        let (db, project_id, root) = setup();
        db.with_conn(|conn| {
            let created = create(conn, &project_id, input())?;
            let batch_id = &created.batch.id;
            let source = &created.jobs[0].id;
            queue_repo::mark_submitting(conn, source)?;
            queue_repo::mark_failed(conn, source, "input", "请求被拒绝")?;
            cancel(conn, batch_id)?;
            let child = queue_repo::regenerate(conn, source)?;
            assert!(child.batch_id.is_none());
            // 模拟在清理任务之后、移除批次时写入失败，所有原任务均应回滚。
            conn.execute_batch(
                "CREATE TEMP TRIGGER fail_delete BEFORE DELETE ON generation_batches
                 BEGIN SELECT RAISE(ABORT, 'delete failed'); END;",
            )?;
            assert!(matches!(delete(conn, batch_id), Err(AppError::Database(_))));
            assert_eq!(detail(conn, batch_id)?.jobs.len(), 3);
            conn.execute_batch("DROP TRIGGER fail_delete")?;

            delete(conn, batch_id)?;
            let original = queue_repo::get_job(conn, source)?;
            assert!(original.batch_id.is_none());
            assert_eq!(original.status, "failed");
            assert_eq!(queue_repo::list_attempts(conn, source)?.len(), 1);
            let child = queue_repo::get_job(conn, &child.id)?;
            assert_eq!(child.source_job_id.as_ref(), Some(source));
            assert_eq!(queue_repo::list_jobs(conn, &project_id)?.len(), 2);
            Ok(())
        })
        .unwrap();
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn creates_batch_from_shots_and_manages_batch() {
        let (db, project_id, root) = setup();
        let shot_ids = db
            .with_conn(|conn| {
                let mut ids = Vec::new();
                for (title, prompt) in [("镜头1", "海边日落"), ("镜头2", "城市夜景")] {
                    let shot = storyboard_service::create_shot(
                        conn,
                        &project_id,
                        ShotInput {
                            scene_id: None,
                            title: title.into(),
                            prompt: prompt.into(),
                            negative_prompt: String::new(),
                            duration_seconds: 3.0,
                            aspect_ratio: "16:9".into(),
                            model: "mock-video-v1".into(),
                            status: None,
                            order_index: None,
                        },
                    )?;
                    ids.push(shot.id);
                }
                Ok(ids)
            })
            .unwrap();

        let detail = db
            .with_conn(|conn| {
                create_from_shots(
                    conn,
                    &project_id,
                    ShotsBatchInput {
                        name: "分镜批次".into(),
                        shot_ids: shot_ids.clone(),
                        provider_id: Some("mock".into()),
                        model: Some("mock-video-v1".into()),
                        max_jobs: None,
                        cost_limit: None,
                    },
                )
            })
            .unwrap();
        assert_eq!(detail.jobs.len(), 2);
        assert!(detail.jobs.iter().all(|job| job.shot_id.is_some()));

        // 镜头状态被置为 queued
        db.with_conn(|conn| {
            let shot = storyboard_repo::get_shot(conn, &shot_ids[0])?;
            assert_eq!(shot.status, "queued");
            Ok(())
        })
        .unwrap();

        // 取消批次后任务均进入 canceled
        let canceled = db.with_conn(|conn| cancel(conn, &detail.batch.id)).unwrap();
        assert_eq!(canceled.counts.canceled, 2);
        assert_eq!(canceled.batch.status, "done");
        let shot = db
            .with_conn(|conn| storyboard_repo::get_shot(conn, &shot_ids[0]))
            .unwrap();
        assert_eq!(shot.status, "draft");

        // 重试失败/取消的任务
        let retried = db
            .with_conn(|conn| retry_failed(conn, &detail.batch.id))
            .unwrap();
        assert_eq!(retried.counts.queued, 2);
        let shot = db
            .with_conn(|conn| storyboard_repo::get_shot(conn, &shot_ids[0]))
            .unwrap();
        assert_eq!(shot.status, "queued");

        // 批次列表与删除
        let summaries = db.with_conn(|conn| list(conn, &project_id)).unwrap();
        assert_eq!(summaries.len(), 1);
        assert!(db.with_conn(|conn| delete(conn, &detail.batch.id)).is_err());
        db.with_conn(|conn| cancel(conn, &detail.batch.id)).unwrap();
        db.with_conn(|conn| delete(conn, &detail.batch.id)).unwrap();
        assert!(
            db.with_conn(|conn| list(conn, &project_id))
                .unwrap()
                .is_empty()
        );
        let _ = std::fs::remove_dir_all(&root);
    }
}
