use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use chrono::{Duration as ChronoDuration, SecondsFormat, Utc};
use serde_json::json;

use crate::assets::service as assets_service;
use crate::error::{AppError, AppResult};
use crate::providers::registry;
use crate::providers::types::{GenerationRequest, PollResult, ProviderContext, ProviderFailure};
use crate::queue::model::{Job, JobDetail, QueueStatus};
use crate::queue::{output, repository};
use crate::storage::db::Db;
use crate::util::project_root;

pub type EventEmitter = Arc<dyn Fn(&str, serde_json::Value) + Send + Sync>;

/// 提交阶段遇到可重试错误时的最大尝试次数（含首次）。
const MAX_SUBMIT_ATTEMPTS: i64 = 3;
/// 轮询/下载阶段连续可重试失败的上限。
const MAX_POLL_RETRIES: i64 = 8;

pub struct QueueService {
    db: Db,
    emit: EventEmitter,
    paused: AtomicBool,
    /// 正在后台处理中的任务 id，避免 500ms 一次的 tick 重复派发同一任务。
    in_flight: Mutex<HashSet<String>>,
}

/// 在上次提交返回前不派发同一任务的重试，避免迟到的结果被当成新尝试的结果。
struct InFlight {
    service: Arc<QueueService>,
    job_id: String,
}

impl Drop for InFlight {
    fn drop(&mut self) {
        if let Ok(mut set) = self.service.in_flight.lock() {
            set.remove(&self.job_id);
        }
    }
}

fn build_request(job: &Job, project_root: PathBuf) -> GenerationRequest {
    GenerationRequest {
        job_id: job.id.clone(),
        project_id: job.project_id.clone(),
        provider_id: job.provider_id.clone(),
        model: job.model.clone(),
        prompt: job.prompt.clone(),
        negative_prompt: job.negative_prompt.clone(),
        params: job.params.clone(),
        reference_image: None,
        project_root,
    }
}

fn iso_after_ms(ms: u64) -> String {
    (Utc::now() + ChronoDuration::milliseconds(ms as i64))
        .to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn backoff_ms(failures: i64, base_ms: u64, cap_ms: u64) -> u64 {
    let exponent = failures.clamp(1, 10) as u32 - 1;
    base_ms.saturating_mul(1u64 << exponent).min(cap_ms)
}

impl QueueService {
    pub fn new(db: Db, emit: EventEmitter) -> Self {
        Self {
            db,
            emit,
            paused: AtomicBool::new(false),
            in_flight: Mutex::new(HashSet::new()),
        }
    }

    pub fn set_paused(&self, paused: bool) {
        self.paused.store(paused, Ordering::SeqCst);
    }

    pub fn is_paused(&self) -> bool {
        self.paused.load(Ordering::SeqCst)
    }

    pub fn emit_event(&self, event: &str, payload: serde_json::Value) {
        (self.emit)(event, payload);
    }

    pub fn notify_project(&self, project_id: &str) {
        self.emit_event("jobs-changed", json!({ "projectId": project_id }));
    }

    /// 启动后台调度循环（每个工作台进程一个）。
    pub fn start(self: &Arc<Self>) {
        let service = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            loop {
                if let Err(err) = service.tick().await {
                    eprintln!("[queue] 调度循环错误：{err}");
                }
                tokio::time::sleep(Duration::from_millis(500)).await;
            }
        });
    }

    pub async fn recover(&self) -> AppResult<usize> {
        self.db
            .call(|conn| repository::recover_interrupted(conn))
            .await
    }

    pub async fn status(&self) -> AppResult<QueueStatus> {
        let paused = self.is_paused();
        let (active, queued) = self
            .db
            .call(|conn| {
                let active: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM generation_jobs WHERE status IN ('submitting','running','downloading','cancel_requested')",
                    [],
                    |row| row.get(0),
                )?;
                let queued: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM generation_jobs WHERE status = 'queued'",
                    [],
                    |row| row.get(0),
                )?;
                Ok((active, queued))
            })
            .await?;
        Ok(QueueStatus {
            paused,
            active,
            queued,
        })
    }

    pub async fn list_jobs(&self, project_id: String) -> AppResult<Vec<Job>> {
        self.db
            .call(move |conn| repository::list_jobs(conn, &project_id))
            .await
    }

    pub async fn job_detail(&self, job_id: String) -> AppResult<JobDetail> {
        self.db
            .call(move |conn| {
                let job = repository::get_job(conn, &job_id)?;
                let attempts = repository::list_attempts(conn, &job_id)?;
                Ok(JobDetail { job, attempts })
            })
            .await
    }

    pub async fn cancel_job(&self, job_id: String) -> AppResult<Job> {
        let job = self
            .db
            .call(move |conn| repository::request_cancel(conn, &job_id))
            .await?;
        self.notify_project(&job.project_id);
        Ok(job)
    }

    pub async fn retry_job(&self, job_id: String) -> AppResult<Job> {
        let job = self
            .db
            .call(move |conn| repository::reset_for_retry(conn, &job_id))
            .await?;
        self.notify_project(&job.project_id);
        Ok(job)
    }

    pub async fn regenerate_job(&self, job_id: String) -> AppResult<Job> {
        let job = self
            .db
            .call(move |conn| repository::regenerate(conn, &job_id))
            .await?;
        self.notify_project(&job.project_id);
        Ok(job)
    }

    pub async fn reconcile_job(
        &self,
        job_id: String,
        remote_task_id: Option<String>,
        confirmed_not_accepted: bool,
    ) -> AppResult<Job> {
        let job = self
            .db
            .call(move |conn| {
                repository::reconcile(
                    conn,
                    &job_id,
                    remote_task_id.as_deref(),
                    confirmed_not_accepted,
                )
            })
            .await?;
        self.notify_project(&job.project_id);
        Ok(job)
    }

    /// 一次调度：派发排队任务 + 推进运行中的任务。
    /// 网络提交、轮询、下载都在独立后台任务中执行，不阻塞调度循环。
    pub async fn tick(self: &Arc<Self>) -> AppResult<()> {
        if !self.is_paused() {
            self.dispatch_queued().await?;
        }
        self.process_active().await?;
        Ok(())
    }

    fn try_begin(self: &Arc<Self>, job_id: &str) -> Option<InFlight> {
        let job_id = job_id.to_string();
        self.in_flight
            .lock()
            .ok()?
            .insert(job_id.clone())
            .then(|| InFlight {
                service: Arc::clone(self),
                job_id,
            })
    }

    async fn dispatch_queued(self: &Arc<Self>) -> AppResult<()> {
        let (counts, queued) = self
            .db
            .call(|conn| {
                let counts = repository::active_counts(conn)?;
                let queued = repository::queued_jobs(conn, 16)?;
                Ok((counts, queued))
            })
            .await?;
        let mut counts: HashMap<String, i64> = counts;

        for mut job in queued {
            let Some(flight) = self.try_begin(&job.id) else {
                continue;
            };
            let Some(provider) = registry::get(&job.provider_id) else {
                self.fail_job(
                    &job,
                    "provider_unknown",
                    "该供应商已删除或不可用，请重新选择供应商并创建任务",
                )
                .await?;
                continue;
            };

            let limit = provider.info().concurrency.max(1) as i64;
            let active = *counts.get(&job.provider_id).unwrap_or(&0);
            if active >= limit {
                continue;
            }

            let id = job.id.clone();
            let attempt = self
                .db
                .call(move |conn| repository::mark_submitting(conn, &id))
                .await?;
            if attempt == 0 {
                continue;
            }
            job.status = "submitting".into();
            self.notify_project(&job.project_id);

            let (root, reference_image) = match self
                .db
                .call({
                    let pid = job.project_id.clone();
                    let asset_id = job.params["referenceAssetId"].as_str().map(str::to_string);
                    let job_id = job.id.clone();
                    move |conn| {
                        let status = repository::get_job(conn, &job_id)?.status;
                        if status == "cancel_requested" {
                            // 尚未进入 provider.submit，可以安全结束。
                            repository::mark_canceled(conn, &job_id)?;
                            return Ok(None);
                        }
                        if status != "submitting" {
                            return Ok(None);
                        }
                        let root = project_root(conn, &pid)?;
                        let image = asset_id
                            .as_deref()
                            .map(|id| crate::providers::reference::resolve(conn, &pid, &root, id))
                            .transpose()?;
                        Ok(Some((root, image)))
                    }
                })
                .await
            {
                Ok(Some(pair)) => pair,
                Ok(None) => {
                    self.notify_project(&job.project_id);
                    continue;
                }
                Err(err) => {
                    self.handle_submit_failure(
                        &job,
                        ProviderFailure::new("input", err.to_string()),
                    )
                    .await;
                    continue;
                }
            };

            *counts.entry(job.provider_id.clone()).or_insert(0) += 1;

            let ctx = ProviderContext {
                job_id: job.id.clone(),
                project_id: job.project_id.clone(),
                project_root: root.clone(),
            };
            let mut request = build_request(&job, root);
            request.reference_image = reference_image;
            let service = Arc::clone(self);
            tauri::async_runtime::spawn(async move {
                let _flight = flight;
                let outcome =
                    tokio::time::timeout(Duration::from_secs(90), provider.submit(&ctx, &request))
                        .await;
                match outcome {
                    Ok(Ok(remote_id)) => {
                        let id = job.id.clone();
                        let remote_for_db = remote_id.clone();
                        match service
                            .db
                            .call(move |conn| repository::mark_running(conn, &id, &remote_for_db))
                            .await
                        {
                            Ok(true) => service.notify_project(&job.project_id),
                            Ok(false) => {
                                // 提交期间任务已被取消：尽力取消远端任务，不覆盖本地状态。
                                let _ = tokio::time::timeout(
                                    Duration::from_secs(15),
                                    provider.cancel(&ctx, &remote_id),
                                )
                                .await;
                                service.notify_project(&job.project_id);
                            }
                            Err(err) => eprintln!("[queue] 标记运行状态失败：{err}"),
                        }
                    }
                    Ok(Err(failure)) => service.handle_submit_failure(&job, failure).await,
                    Err(_) => {
                        service
                            .handle_submit_failure(
                                &job,
                                ProviderFailure::new("network", "提交任务超时"),
                            )
                            .await
                    }
                }
            });
        }
        Ok(())
    }

    async fn handle_submit_failure(&self, job: &Job, failure: ProviderFailure) {
        let id = job.id.clone();
        let result = self
            .db
            .call(move |conn| {
                let tx = conn.transaction()?;
                if failure.submission_uncertain {
                    let message = format!(
                        "{}。提交结果不确定，请先到服务商后台核对是否已受理。",
                        failure.message
                    );
                    repository::mark_unknown(&tx, &id, &message)?;
                } else if repository::get_job(&tx, &id)?.status == "cancel_requested" {
                    repository::mark_canceled(&tx, &id)?;
                } else if failure.retryable {
                    let failures = repository::increment_failures(&tx, &id)?;
                    if failures < MAX_SUBMIT_ATTEMPTS {
                        let next = iso_after_ms(backoff_ms(failures, 1500, 30_000));
                        repository::requeue_after_failure(
                            &tx,
                            &id,
                            &failure.error_type,
                            &failure.message,
                            &next,
                        )?;
                    } else {
                        let message = format!("提交连续失败 {failures} 次：{}", failure.message);
                        repository::mark_failed(&tx, &id, &failure.error_type, &message)?;
                    }
                } else {
                    repository::mark_failed(&tx, &id, &failure.error_type, &failure.message)?;
                }
                tx.commit()?;
                Ok(())
            })
            .await;
        if let Err(err) = result {
            eprintln!("[queue] 记录提交结果失败：{err}");
        }
        self.notify_project(&job.project_id);
    }

    async fn process_active(self: &Arc<Self>) -> AppResult<()> {
        let active = self.db.call(|conn| repository::active_jobs(conn)).await?;
        for job in active {
            let Some(flight) = self.try_begin(&job.id) else {
                continue;
            };
            let service = Arc::clone(self);
            let job_id = job.id.clone();
            tauri::async_runtime::spawn(async move {
                let _flight = flight;
                if let Err(err) = service.process_job(job).await {
                    eprintln!("[queue] 处理任务 {job_id} 失败：{err}");
                }
            });
        }
        Ok(())
    }

    async fn handle_remote_failure(
        &self,
        job: &Job,
        failure: ProviderFailure,
        downloading: bool,
    ) -> AppResult<()> {
        if !failure.retryable {
            return self
                .fail_job(job, &failure.error_type, &failure.message)
                .await;
        }
        let id = job.id.clone();
        let failures = self
            .db
            .call(move |conn| {
                let failures = repository::increment_failures(conn, &id)?;
                if failures < MAX_POLL_RETRIES {
                    if downloading {
                        let next = iso_after_ms(backoff_ms(failures, 2000, 60_000));
                        repository::mark_running_after_download_failure(conn, &id, &next)?;
                    } else {
                        let next = iso_after_ms(backoff_ms(failures, 1500, 60_000));
                        repository::schedule_poll(conn, &id, &next)?;
                    }
                }
                Ok(failures)
            })
            .await?;
        if failures >= MAX_POLL_RETRIES {
            let action = if downloading { "下载" } else { "轮询" };
            let message = format!("{action}连续失败 {failures} 次：{}", failure.message);
            self.fail_job(job, &failure.error_type, &message).await?;
        } else if downloading {
            self.notify_project(&job.project_id);
        }
        Ok(())
    }

    async fn process_job(&self, job: Job) -> AppResult<()> {
        let Some(remote_id) = job.remote_task_id.as_deref() else {
            let id = job.id.clone();
            self.db
                .call(move |conn| {
                    repository::mark_unknown(
                        conn,
                        &id,
                        "缺少远端任务标识，请先到服务商后台核对是否已受理。",
                    )
                })
                .await?;
            self.notify_project(&job.project_id);
            return Ok(());
        };
        let pid = job.project_id.clone();
        let root = self.db.call(move |conn| project_root(conn, &pid)).await?;
        let ctx = ProviderContext {
            job_id: job.id.clone(),
            project_id: job.project_id.clone(),
            project_root: root.clone(),
        };
        if job.status == "cancel_requested" {
            if let Some(provider) = registry::get(&job.provider_id) {
                let _ =
                    tokio::time::timeout(Duration::from_secs(15), provider.cancel(&ctx, remote_id))
                        .await;
            }
            return self.finish_cancel(&job).await;
        }

        let relative = format!("assets/generated/{}.mp4", job.id);
        let path = root.join(&relative);
        // 本地可补登记时，即使供应商已移除或远端结果已过期也无需访问网络。
        let cached = output::complete(&path, job.output_path.as_ref() == Some(&relative)).await;
        let provider = registry::get(&job.provider_id);
        let request = build_request(&job, root.clone());
        if !cached {
            let Some(provider) = &provider else {
                return self
                    .fail_job(
                        &job,
                        "provider_unknown",
                        "该供应商已删除或不可用，请检查原连接",
                    )
                    .await;
            };
            if job.status == "running" {
                let polled = tokio::time::timeout(
                    Duration::from_secs(40),
                    provider.poll(&ctx, remote_id, &request),
                )
                .await
                .unwrap_or_else(|_| Err(ProviderFailure::new("network", "查询任务超时")));
                match polled {
                    Err(failure) => return self.handle_remote_failure(&job, failure, false).await,
                    Ok(PollResult::Running { progress }) => {
                        let next_at = iso_after_ms(provider.info().poll_interval_ms.max(250));
                        let id = job.id.clone();
                        let should_emit =
                            (progress - job.progress).abs() >= 0.04 || progress >= 0.9;
                        self.db
                            .call(move |conn| {
                                if should_emit {
                                    repository::update_progress(conn, &id, progress)?;
                                }
                                repository::schedule_poll_ok(conn, &id, &next_at)
                            })
                            .await?;
                        if should_emit {
                            self.notify_project(&job.project_id);
                        }
                        return Ok(());
                    }
                    Ok(PollResult::Failed {
                        error_type,
                        message,
                    }) => {
                        return self.fail_job(&job, &error_type, &message).await;
                    }
                    Ok(PollResult::Canceled) => return self.finish_cancel(&job).await,
                    Ok(PollResult::Succeeded) => {}
                }
            }
        }
        if job.status == "running" {
            let id = job.id.clone();
            if !self
                .db
                .call(move |conn| repository::mark_downloading(conn, &id))
                .await?
            {
                // 轮询期间已被取消。
                return Ok(());
            }
            self.notify_project(&job.project_id);
        }
        if !cached
            && let Some(provider) = provider
            && let Err(failure) =
                output::download(provider.as_ref(), &ctx, remote_id, &request, &path).await
        {
            return self.handle_remote_failure(&job, failure, true).await;
        }
        if let Err(err) = self.register_output(&job, root, relative).await {
            self.fail_job(&job, "storage", &format!("视频已下载，素材登记失败：{err}"))
                .await?;
        }
        Ok(())
    }

    async fn finish_cancel(&self, job: &Job) -> AppResult<()> {
        let id = job.id.clone();
        self.db
            .call(move |conn| {
                let tx = conn.transaction()?;
                repository::mark_canceled(&tx, &id)?;
                tx.commit()?;
                Ok(())
            })
            .await?;
        self.notify_project(&job.project_id);
        Ok(())
    }

    async fn register_output(&self, job: &Job, root: PathBuf, relative: String) -> AppResult<()> {
        let id = job.id.clone();
        let rel = relative.clone();
        if !self
            .db
            .call(move |conn| repository::record_download(conn, &id, &rel))
            .await?
        {
            return Ok(());
        }
        let pid = job.project_id.clone();
        let jid = job.id.clone();
        let rel = relative.clone();
        let root_for_asset = root.clone();
        let row = tauri::async_runtime::spawn_blocking(move || {
            assets_service::prepare_generated(&root_for_asset, &pid, &jid, &rel)
        })
        .await
        .map_err(|err| AppError::Internal(format!("素材登记线程失败：{err}")))??;

        // 素材、任务和回填在同一事务中完成。取消抢先发生时回滚，保留完整文件供恢复。
        let id = job.id.clone();
        let canvas_node = job.canvas_node_id.clone();
        let shot = job.shot_id.clone();
        let result = self
            .db
            .call(move |conn| {
                let tx = conn.transaction()?;
                let asset = assets_service::insert_prepared_row(&tx, &root, row)?;
                if !repository::mark_succeeded(&tx, &id, &relative, &asset.id)? {
                    return Ok(None);
                }
                let attached = if let Some(node) = canvas_node {
                    crate::canvas::service::attach_asset(
                        &tx,
                        &asset.project_id,
                        &node,
                        &asset.id,
                        &asset.name,
                    )?
                } else {
                    false
                };
                if let Some(shot) = shot {
                    repository::update_shot_status(&tx, &shot, "done", Some(&asset.id))?;
                }
                tx.commit()?;
                Ok(Some((asset, attached)))
            })
            .await?;
        if let Some((asset, attached)) = result {
            if attached {
                self.emit_event(
                    "canvas-changed",
                    json!({
                        "projectId": job.project_id,
                        "nodeId": job.canvas_node_id,
                        "assetId": asset.id,
                        "name": asset.name,
                    }),
                );
            }
            self.emit_event("assets-changed", json!({ "projectId": job.project_id }));
            self.notify_project(&job.project_id);
        }
        Ok(())
    }

    async fn fail_job(&self, job: &Job, error_type: &str, message: &str) -> AppResult<()> {
        let id = job.id.clone();
        let error_type = error_type.to_string();
        let message = message.to_string();
        self.db
            .call(move |conn| {
                let tx = conn.transaction()?;
                repository::mark_failed(&tx, &id, &error_type, &message)?;
                tx.commit()?;
                Ok(())
            })
            .await?;
        self.notify_project(&job.project_id);
        Ok(())
    }
}

pub fn validate_queue_job_exists(db: &Db, job_id: &str) -> AppResult<Job> {
    db.with_conn(|conn| repository::get_job(conn, job_id))
}

#[allow(dead_code)]
pub fn ensure_ready(state: &crate::AppState) -> AppResult<&Arc<QueueService>> {
    if state.queue.is_paused() {
        return Err(AppError::Validation("队列已暂停派发".into()));
    }
    Ok(&state.queue)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::model::CreateProjectInput;
    use crate::project::service as project_service;
    use crate::queue::model::NewJob;
    use crate::util::new_id;

    fn setup() -> (Db, String, std::path::PathBuf) {
        crate::providers::registry::register_mock_for_tests();
        let db = Db::open_in_memory().unwrap();
        let temp = std::env::temp_dir().join(format!("motion-rust-queue-{}", new_id()));
        std::fs::create_dir_all(&temp).unwrap();
        let project = db
            .with_conn(|conn| {
                project_service::create(
                    conn,
                    &temp,
                    CreateProjectInput {
                        name: "队列测试".into(),
                        aspect_ratio: "16:9".into(),
                    },
                )
            })
            .unwrap();
        let root = std::path::PathBuf::from(&project.root_dir);
        (db, project.id, root)
    }

    fn new_job(project_id: &str, prompt: &str) -> NewJob {
        NewJob {
            id: new_id(),
            project_id: project_id.to_string(),
            batch_id: None,
            shot_id: None,
            canvas_node_id: None,
            provider_id: "mock".into(),
            model: "mock-video-v1".into(),
            prompt: prompt.into(),
            negative_prompt: String::new(),
            params: json!({ "durationSeconds": 3.0, "aspectRatio": "16:9" }),
        }
    }

    #[test]
    fn cancel_and_retry_state_transitions() {
        let (db, project_id, root) = setup();
        let job = new_job(&project_id, "测试提示词");
        let created = db
            .with_conn(|conn| repository::insert_job(conn, &job))
            .unwrap();
        assert_eq!(created.status, "queued");

        let canceled = db
            .with_conn(|conn| repository::request_cancel(conn, &created.id))
            .unwrap();
        assert_eq!(canceled.status, "canceled");

        let retried = db
            .with_conn(|conn| repository::reset_for_retry(conn, &created.id))
            .unwrap();
        assert_eq!(retried.status, "queued");

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn recover_marks_interrupted_submit_as_unknown() {
        let (db, project_id, root) = setup();
        let job = new_job(&project_id, "测试");
        let created = db
            .with_conn(|conn| repository::insert_job(conn, &job))
            .unwrap();
        db.with_conn(|conn| {
            repository::mark_submitting(conn, &created.id)?;
            let changed = repository::recover_interrupted(conn)?;
            assert_eq!(changed, 1);
            let after = repository::get_job(conn, &created.id)?;
            assert_eq!(after.status, "unknown");
            assert_eq!(after.error_type.as_deref(), Some("provider_unknown"));
            assert!(repository::reset_for_retry(conn, &created.id).is_err());
            assert_eq!(
                repository::request_cancel(conn, &created.id)?.status,
                "unknown"
            );
            let attempts = repository::list_attempts(conn, &created.id)?;
            assert_eq!(attempts[0].status, "unknown");
            assert!(attempts[0].finished_at.is_some());
            Ok(())
        })
        .unwrap();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn recovering_a_remote_job_never_queues_another_submission() {
        let (db, project_id, root) = setup();
        let job = new_job(&project_id, "已受理");
        db.with_conn(|conn| {
            repository::insert_job(conn, &job)?;
            repository::mark_submitting(conn, &job.id)?;
            repository::mark_running(conn, &job.id, "remote-1")?;
            repository::mark_failed(conn, &job.id, "network", "查询失败")?;
            let recovered = repository::reset_for_retry(conn, &job.id)?;
            assert_eq!(recovered.remote_task_id.as_deref(), Some("remote-1"));
            assert_eq!(recovered.status, "running");
            assert_eq!(repository::mark_submitting(conn, &job.id)?, 0);
            let attempts = repository::list_attempts(conn, &job.id)?;
            assert_eq!(attempts[0].error_message.as_deref(), Some("查询失败"));
            assert_eq!(attempts[1].provider_job_id.as_deref(), Some("remote-1"));
            Ok(())
        })
        .unwrap();
        let _ = std::fs::remove_dir_all(root);
    }

    async fn wait_for_status(db: &Db, job_id: &str, expected: &[&str], timeout_ms: u64) -> Job {
        let deadline = std::time::Instant::now() + Duration::from_millis(timeout_ms);
        loop {
            let job = db
                .with_conn(|conn| repository::get_job(conn, job_id))
                .unwrap();
            if expected.contains(&job.status.as_str()) {
                return job;
            }
            if std::time::Instant::now() >= deadline {
                panic!(
                    "等待任务状态超时：当前 {}，期望 {:?}，错误 {:?}",
                    job.status, expected, job.error_message
                );
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    /// 端到端验证 mock 服务商：提交 → 轮询完成 → 下载 → 注册素材 → 任务成功。
    /// 需要本机 FFmpeg；不可用时跳过。
    #[test]
    fn mock_provider_completes_job_end_to_end() {
        if !crate::media::ffmpeg::ffmpeg_available() {
            eprintln!("跳过：本机没有 FFmpeg");
            return;
        }
        let (db, project_id, root) = setup();
        let service = Arc::new(QueueService::new(db.clone(), Arc::new(|_, _| {})));
        let job = new_job(&project_id, "一段演示镜头");
        let created = db
            .with_conn(|conn| repository::insert_job(conn, &job))
            .unwrap();

        tauri::async_runtime::block_on(async {
            // 派发（提交在后台任务中执行）
            service.tick().await.unwrap();
            let after_dispatch = wait_for_status(&db, &created.id, &["running"], 3_000).await;
            // 把远端提交时间拨回过去，让 mock 直接完成，并清掉轮询间隔
            let remote = after_dispatch.remote_task_id.clone().unwrap();
            let parts: Vec<&str> = remote.split(':').collect();
            let past_id = format!("mock:{}:{}", 0, parts.get(2).copied().unwrap_or("x"));
            db.with_conn(|conn| {
                conn.execute(
                    "UPDATE generation_jobs SET remote_task_id = ?2, next_poll_at = NULL WHERE id = ?1",
                    rusqlite::params![created.id, past_id],
                )?;
                Ok(())
            })
            .unwrap();
            service.tick().await.unwrap();
            let finished = wait_for_status(&db, &created.id, &["succeeded", "failed"], 5_000).await;
            assert_eq!(
                finished.status, "succeeded",
                "错误信息：{:?}",
                finished.error_message
            );
            assert!(finished.output_asset_id.is_some());
            let assets = db
                .with_conn(|conn| assets_service::list(conn, &project_id))
                .unwrap();
            assert_eq!(assets.len(), 1);
        });

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn completed_job_backfills_canvas_node() {
        if !crate::media::ffmpeg::ffmpeg_available() {
            eprintln!("跳过：本机没有 FFmpeg");
            return;
        }
        let (db, project_id, root) = setup();
        // 准备一个画布 videoGen 节点（默认画布）
        let canvas_id = db
            .with_conn(|conn| crate::canvas::service::list_canvases(conn, &project_id))
            .unwrap()
            .into_iter()
            .next()
            .expect("默认画布")
            .id;
        db.with_conn(|conn| {
            crate::canvas::service::save(
                conn,
                &canvas_id,
                &crate::canvas::model::CanvasGraph {
                    nodes: vec![crate::canvas::model::CanvasNode {
                        id: "gen-1".into(),
                        node_type: "videoGen".into(),
                        position: crate::canvas::model::Point { x: 0.0, y: 0.0 },
                        width: None,
                        height: None,
                        data: serde_json::json!({ "kind": "videoGen", "prompt": "海边日落" }),
                    }],
                    edges: vec![],
                    viewport: None,
                },
            )
        })
        .unwrap();
        let service = Arc::new(QueueService::new(db.clone(), Arc::new(|_, _| {})));
        let mut job = new_job(&project_id, "海边日落");
        job.canvas_node_id = Some("gen-1".into());
        let created = db
            .with_conn(|conn| repository::insert_job(conn, &job))
            .unwrap();
        tauri::async_runtime::block_on(async {
            service.tick().await.unwrap();
            let running = wait_for_status(&db, &created.id, &["running"], 3_000).await;
            let remote = running.remote_task_id.clone().unwrap();
            let suffix = remote.rsplit(':').next().unwrap_or("x").to_string();
            db.with_conn(|conn| {
                conn.execute(
                    "UPDATE generation_jobs SET remote_task_id = ?2, next_poll_at = NULL WHERE id = ?1",
                    rusqlite::params![created.id, format!("mock:0:{suffix}")],
                )?;
                Ok(())
            })
            .unwrap();
            service.tick().await.unwrap();
            let finished = wait_for_status(&db, &created.id, &["succeeded", "failed"], 5_000).await;
            assert_eq!(
                finished.status, "succeeded",
                "错误：{:?}",
                finished.error_message
            );
        });
        let graph = db
            .with_conn(|conn| crate::canvas::service::load(conn, &canvas_id))
            .unwrap();
        let asset_id = graph.nodes[0].data["assetId"].as_str().unwrap();
        assert!(!asset_id.is_empty());
        assert_eq!(graph.nodes[0].data["prompt"], "海边日落");
        let history = graph.nodes[0].data["history"].as_array().unwrap();
        assert_eq!(history.len(), 1);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn backoff_grows_and_caps() {
        assert_eq!(backoff_ms(1, 1500, 30_000), 1500);
        assert_eq!(backoff_ms(2, 1500, 30_000), 3000);
        assert_eq!(backoff_ms(3, 1500, 30_000), 6000);
        assert_eq!(backoff_ms(20, 1500, 30_000), 30_000);
    }

    #[test]
    fn queued_jobs_are_limited_per_provider() {
        let (db, project_id, root) = setup();
        db.with_conn(|conn| {
            for provider in ["A", "A", "A", "B"] {
                let mut job = new_job(&project_id, "测试");
                job.provider_id = provider.into();
                repository::insert_job(conn, &job)?;
            }
            let page = repository::queued_jobs(conn, 1)?;
            assert_eq!(page.len(), 2);
            assert_ne!(page[0].provider_id, page[1].provider_id);
            Ok(())
        })
        .unwrap();
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn conditional_transitions_respect_cancel() {
        let (db, project_id, root) = setup();
        let job = new_job(&project_id, "取消竞态");
        let created = db
            .with_conn(|conn| repository::insert_job(conn, &job))
            .unwrap();
        db.with_conn(|conn| {
            repository::mark_submitting(conn, &created.id)?;
            let pending = repository::request_cancel(conn, &created.id)?;
            assert_eq!(pending.status, "cancel_requested");
            // 迟到的结果不能恢复运行，但必须保留查询凭据。
            assert!(repository::mark_running(conn, &created.id, "remote-1")?);
            repository::requeue_after_failure(
                conn,
                &created.id,
                "network",
                "timeout",
                &iso_after_ms(500),
            )?;
            assert_eq!(repository::mark_submitting(conn, &created.id)?, 0);
            let after = repository::get_job(conn, &created.id)?;
            assert_eq!(after.status, "cancel_requested");
            assert_eq!(after.remote_task_id.as_deref(), Some("remote-1"));
            repository::mark_canceled(conn, &created.id)?;
            assert_eq!(
                repository::reset_for_retry(conn, &created.id)?.status,
                "running"
            );
            Ok(())
        })
        .unwrap();
        let _ = std::fs::remove_dir_all(&root);
    }
}
