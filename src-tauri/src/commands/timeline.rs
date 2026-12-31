use tauri::State;

use crate::AppState;
use crate::error::{AppError, AppResult};
use crate::timeline::model::{ExportOptions, ExportRecord, TimelineLoad, TimelineSaveInput};
use crate::timeline::service;

#[tauri::command]
pub async fn timeline_load(
    state: State<'_, AppState>,
    project_id: String,
) -> AppResult<TimelineLoad> {
    state
        .db
        .call(move |conn| service::load(conn, &project_id))
        .await
}

#[tauri::command]
pub async fn timeline_save(
    state: State<'_, AppState>,
    project_id: String,
    input: TimelineSaveInput,
) -> AppResult<TimelineLoad> {
    state
        .db
        .call(move |conn| service::save(conn, &project_id, input))
        .await
}

#[tauri::command]
pub async fn timeline_export(
    state: State<'_, AppState>,
    project_id: String,
    options: ExportOptions,
) -> AppResult<ExportRecord> {
    let pid = project_id.clone();
    let plan = state
        .db
        .call(move |conn| service::prepare_export(conn, &pid, options))
        .await?;

    let emit = state.emit.clone();
    let plan_for_run = plan.clone();
    let run_result = match tauri::async_runtime::spawn_blocking(move || {
        service::run_export_plan(&plan_for_run, emit.as_ref())
    })
    .await
    {
        Ok(result) => result,
        Err(err) => Err(AppError::Internal(format!("导出线程失败：{err}"))),
    };

    let record = state
        .db
        .call(move |conn| service::finish_export(conn, &plan, run_result))
        .await?;
    if record.status == "succeeded" {
        (state.emit)(
            "assets-changed",
            serde_json::json!({ "projectId": record.project_id }),
        );
    }
    Ok(record)
}

#[tauri::command]
pub async fn exports_list(
    state: State<'_, AppState>,
    project_id: String,
) -> AppResult<Vec<ExportRecord>> {
    state
        .db
        .call(move |conn| service::list_exports(conn, &project_id))
        .await
}
