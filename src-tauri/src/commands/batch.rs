use tauri::State;

use crate::AppState;
use crate::batch::model::{BatchCreateInput, BatchDetail, BatchSummary, ShotsBatchInput};
use crate::batch::service;
use crate::error::AppResult;

#[tauri::command]
pub async fn batches_list(
    state: State<'_, AppState>,
    project_id: String,
) -> AppResult<Vec<BatchSummary>> {
    state
        .db
        .call(move |conn| service::list(conn, &project_id))
        .await
}

#[tauri::command]
pub async fn batch_detail(state: State<'_, AppState>, id: String) -> AppResult<BatchDetail> {
    state.db.call(move |conn| service::detail(conn, &id)).await
}

#[tauri::command]
pub async fn batch_create(
    state: State<'_, AppState>,
    project_id: String,
    input: BatchCreateInput,
) -> AppResult<BatchDetail> {
    let pid = project_id.clone();
    let detail = state
        .db
        .call(move |conn| service::create(conn, &project_id, input))
        .await?;
    state.queue.notify_project(&pid);
    Ok(detail)
}

#[tauri::command]
pub async fn batch_create_from_shots(
    state: State<'_, AppState>,
    project_id: String,
    input: ShotsBatchInput,
) -> AppResult<BatchDetail> {
    let pid = project_id.clone();
    let detail = state
        .db
        .call(move |conn| service::create_from_shots(conn, &project_id, input))
        .await?;
    state.queue.notify_project(&pid);
    Ok(detail)
}

#[tauri::command]
pub async fn batch_cancel(state: State<'_, AppState>, id: String) -> AppResult<BatchDetail> {
    let detail = state
        .db
        .call(move |conn| service::cancel(conn, &id))
        .await?;
    state.queue.notify_project(&detail.batch.project_id);
    Ok(detail)
}

#[tauri::command]
pub async fn batch_retry_failed(state: State<'_, AppState>, id: String) -> AppResult<BatchDetail> {
    let detail = state
        .db
        .call(move |conn| service::retry_failed(conn, &id))
        .await?;
    state.queue.notify_project(&detail.batch.project_id);
    Ok(detail)
}

#[tauri::command]
pub async fn batch_delete(state: State<'_, AppState>, id: String) -> AppResult<()> {
    let project_id = state
        .db
        .call(move |conn| service::delete(conn, &id))
        .await?;
    state.queue.notify_project(&project_id);
    Ok(())
}
