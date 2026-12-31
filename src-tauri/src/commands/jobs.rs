use tauri::State;

use crate::AppState;
use crate::error::AppResult;
use crate::providers::{ProviderInfo, registry};
use crate::queue::model::{Job, JobDetail, QueueStatus};

#[tauri::command]
pub fn providers_list() -> Vec<ProviderInfo> {
    registry::list_info()
}

#[tauri::command]
pub async fn jobs_list(state: State<'_, AppState>, project_id: String) -> AppResult<Vec<Job>> {
    state.queue.list_jobs(project_id).await
}

#[tauri::command]
pub async fn job_detail(state: State<'_, AppState>, id: String) -> AppResult<JobDetail> {
    state.queue.job_detail(id).await
}

#[tauri::command]
pub async fn job_cancel(state: State<'_, AppState>, id: String) -> AppResult<Job> {
    state.queue.cancel_job(id).await
}

#[tauri::command]
pub async fn job_retry(state: State<'_, AppState>, id: String) -> AppResult<Job> {
    state.queue.retry_job(id).await
}

#[tauri::command]
pub async fn job_regenerate(state: State<'_, AppState>, id: String) -> AppResult<Job> {
    state.queue.regenerate_job(id).await
}

#[tauri::command]
pub async fn job_reconcile(
    state: State<'_, AppState>,
    id: String,
    remote_task_id: Option<String>,
    confirmed_not_accepted: bool,
) -> AppResult<Job> {
    state
        .queue
        .reconcile_job(id, remote_task_id, confirmed_not_accepted)
        .await
}

#[tauri::command]
pub async fn queue_pause(state: State<'_, AppState>, paused: bool) -> AppResult<QueueStatus> {
    state.queue.set_paused(paused);
    let status = state.queue.status().await?;
    state.queue.emit_event(
        "queue-changed",
        serde_json::json!({
            "paused": status.paused,
            "active": status.active,
            "queued": status.queued,
        }),
    );
    Ok(status)
}

#[tauri::command]
pub async fn queue_status(state: State<'_, AppState>) -> AppResult<QueueStatus> {
    state.queue.status().await
}
