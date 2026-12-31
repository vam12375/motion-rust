use serde_json::json;
use tauri::State;

use crate::AppState;
use crate::assets::model::{Asset, UpdateAssetInput};
use crate::assets::service;
use crate::error::{AppError, AppResult};
use crate::media::ffmpeg;
use crate::util::{project_root, resolve_relative};

#[tauri::command]
pub async fn assets_list(
    state: State<'_, AppState>,
    project_id: String,
) -> AppResult<Vec<Asset>> {
    state
        .db
        .call(move |conn| service::list(conn, &project_id))
        .await
}

#[tauri::command]
pub async fn assets_import(
    state: State<'_, AppState>,
    project_id: String,
    source_paths: Vec<String>,
) -> AppResult<Vec<Asset>> {
    // 文件拷贝、哈希、ffprobe 与缩略图在数据库锁之外执行。
    let pid = project_id.clone();
    let root = state
        .db
        .call(move |conn| project_root(conn, &pid))
        .await?;
    let pid_for_io = project_id.clone();
    let root_for_io = root.clone();
    let rows = tauri::async_runtime::spawn_blocking(move || {
        service::prepare_import(&root_for_io, &pid_for_io, source_paths)
    })
    .await
    .map_err(|err| AppError::Internal(format!("导入线程失败：{err}")))??;
    let assets = state
        .db
        .call(move |conn| service::insert_prepared(conn, &root, rows))
        .await?;
    (state.emit)("assets-changed", json!({ "projectId": project_id }));
    Ok(assets)
}

#[tauri::command]
pub async fn asset_thumbnail(
    state: State<'_, AppState>,
    id: String,
) -> AppResult<Option<String>> {
    state
        .db
        .call(move |conn| service::thumbnail_data_url(conn, &id))
        .await
}

#[tauri::command]
pub async fn asset_waveform(state: State<'_, AppState>, id: String) -> AppResult<Vec<f32>> {
    let path = state
        .db
        .call(move |conn| {
            let row = crate::assets::repository::get(conn, &id)?;
            let root = project_root(conn, &row.project_id)?;
            resolve_relative(&root, &row.relative_path)
        })
        .await?;
    tauri::async_runtime::spawn_blocking(move || ffmpeg::waveform(&path))
        .await
        .map_err(|err| AppError::Internal(format!("分析音频失败：{err}")))?
}

#[tauri::command]
pub async fn asset_update(
    state: State<'_, AppState>,
    id: String,
    input: UpdateAssetInput,
) -> AppResult<Asset> {
    let asset = state
        .db
        .call(move |conn| service::update(conn, &id, input))
        .await?;
    (state.emit)(
        "assets-changed",
        json!({ "projectId": asset.project_id.clone() }),
    );
    Ok(asset)
}

#[tauri::command]
pub async fn asset_delete(state: State<'_, AppState>, id: String) -> AppResult<()> {
    let project_id = state
        .db
        .call({
            let id = id.clone();
            move |conn| service::get(conn, &id).map(|asset| asset.project_id)
        })
        .await?;
    state
        .db
        .call(move |conn| service::delete(conn, &id))
        .await?;
    (state.emit)("assets-changed", json!({ "projectId": project_id }));
    Ok(())
}

#[tauri::command]
pub async fn assets_organize(
    state: State<'_, AppState>,
    project_id: String,
    ids: Vec<String>,
    group_name: Option<String>,
    favorite: Option<bool>,
) -> AppResult<()> {
    let pid = project_id.clone();
    state
        .db
        .call(move |conn| service::organize(conn, &pid, &ids, group_name.as_deref(), favorite))
        .await?;
    (state.emit)("assets-changed", json!({ "projectId": project_id }));
    Ok(())
}

#[tauri::command]
pub async fn assets_export(
    state: State<'_, AppState>,
    project_id: String,
    ids: Vec<String>,
    destination: std::path::PathBuf,
) -> AppResult<std::path::PathBuf> {
    use crate::project::transfer;
    let (root, rows) = state
        .db
        .call(move |conn| transfer::selected_assets(conn, &project_id, &ids))
        .await?;
    tauri::async_runtime::spawn_blocking(move || transfer::export(&root, rows, &destination))
        .await
        .map_err(|err| AppError::Internal(format!("素材导出线程失败：{err}")))?
}
