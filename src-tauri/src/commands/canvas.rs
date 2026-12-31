use tauri::State;

use crate::AppState;
use crate::canvas::model::{
    CanvasEdge, CanvasGraph, CanvasMeta, CanvasPatch, CanvasPatchResult, CanvasSearchHit,
    CanvasSummary, CanvasViewportData, Viewport, ViewportQuery,
};
use crate::canvas::service;
use crate::error::AppResult;

#[tauri::command]
pub async fn canvases_list(
    state: State<'_, AppState>,
    project_id: String,
) -> AppResult<Vec<CanvasSummary>> {
    state
        .db
        .call(move |conn| service::list_canvases(conn, &project_id))
        .await
}

#[tauri::command]
pub async fn canvas_create(
    state: State<'_, AppState>,
    project_id: String,
    name: String,
) -> AppResult<CanvasSummary> {
    state
        .db
        .call(move |conn| service::create_canvas(conn, &project_id, &name))
        .await
}

#[tauri::command]
pub async fn canvas_rename(
    state: State<'_, AppState>,
    id: String,
    name: String,
) -> AppResult<CanvasSummary> {
    state
        .db
        .call(move |conn| service::rename_canvas(conn, &id, &name))
        .await
}

#[tauri::command]
pub async fn canvas_delete(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state
        .db
        .call(move |conn| service::delete_canvas(conn, &id))
        .await
}

#[tauri::command]
pub async fn canvas_load(state: State<'_, AppState>, canvas_id: String) -> AppResult<CanvasGraph> {
    state
        .db
        .call(move |conn| service::load(conn, &canvas_id))
        .await
}

#[tauri::command]
pub async fn canvas_save(
    state: State<'_, AppState>,
    canvas_id: String,
    graph: CanvasGraph,
) -> AppResult<()> {
    state
        .db
        .call(move |conn| service::save(conn, &canvas_id, &graph))
        .await
}

#[tauri::command]
pub async fn canvas_save_viewport(
    state: State<'_, AppState>,
    canvas_id: String,
    viewport: Viewport,
) -> AppResult<()> {
    state
        .db
        .call(move |conn| service::save_viewport(conn, &canvas_id, &viewport))
        .await
}

#[tauri::command]
pub async fn canvas_meta(state: State<'_, AppState>, canvas_id: String) -> AppResult<CanvasMeta> {
    state
        .db
        .call(move |conn| service::meta(conn, &canvas_id))
        .await
}

#[tauri::command]
pub async fn canvas_viewport(
    state: State<'_, AppState>,
    canvas_id: String,
    query: ViewportQuery,
) -> AppResult<CanvasViewportData> {
    state
        .db
        .call(move |conn| service::viewport(conn, &canvas_id, query))
        .await
}

#[tauri::command]
pub async fn canvas_selection_edges(
    state: State<'_, AppState>,
    canvas_id: String,
    node_ids: Vec<String>,
    include_external: bool,
) -> AppResult<Vec<CanvasEdge>> {
    state
        .db
        .call(move |conn| service::selection_edges(conn, &canvas_id, &node_ids, include_external))
        .await
}

#[tauri::command]
pub async fn canvas_search(
    state: State<'_, AppState>,
    canvas_id: String,
    query: String,
    limit: Option<u32>,
) -> AppResult<Vec<CanvasSearchHit>> {
    state
        .db
        .call(move |conn| service::search(conn, &canvas_id, &query, limit))
        .await
}

#[tauri::command]
pub async fn canvas_overview(
    state: State<'_, AppState>,
    canvas_id: String,
    max_points: Option<u32>,
) -> AppResult<Vec<crate::canvas::model::NodePoint>> {
    state
        .db
        .call(move |conn| service::overview(conn, &canvas_id, max_points))
        .await
}

#[tauri::command]
pub async fn canvas_apply_patch(
    state: State<'_, AppState>,
    canvas_id: String,
    patch: CanvasPatch,
) -> AppResult<CanvasPatchResult> {
    state
        .db
        .call(move |conn| service::apply_patch(conn, &canvas_id, &patch))
        .await
}

#[tauri::command]
pub async fn canvas_bulk_insert(
    state: State<'_, AppState>,
    canvas_id: String,
    graph: CanvasGraph,
) -> AppResult<CanvasPatchResult> {
    state
        .db
        .call(move |conn| service::bulk_insert(conn, &canvas_id, &graph))
        .await
}

/// 性能测试辅助：生成网格节点，用于验证 10 万级节点下的视口查询与渲染。
#[tauri::command]
pub async fn canvas_stress_seed(
    state: State<'_, AppState>,
    canvas_id: String,
    count: u32,
) -> AppResult<CanvasPatchResult> {
    state
        .db
        .call(move |conn| service::seed_stress(conn, &canvas_id, count))
        .await
}

#[tauri::command]
pub async fn canvas_workflow_inputs(
    state: State<'_, AppState>,
    canvas_id: String,
    node_ids: Vec<String>,
) -> AppResult<CanvasGraph> {
    state
        .db
        .call(move |conn| crate::canvas::workflow::inputs(conn, &canvas_id, &node_ids))
        .await
}

#[tauri::command]
pub async fn canvas_write_output(
    state: State<'_, AppState>,
    canvas_id: String,
    node_id: String,
    output: serde_json::Value,
) -> AppResult<()> {
    state
        .db
        .call(move |conn| crate::canvas::workflow::write_output(conn, &canvas_id, &node_id, output))
        .await
}

#[tauri::command]
pub async fn canvas_has_node(
    state: State<'_, AppState>,
    canvas_id: String,
    node_id: String,
    node_type: String,
) -> AppResult<bool> {
    state.db.call(move |conn| {
        Ok(conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM canvas_nodes WHERE id=?1 AND canvas_id=?2 AND node_type=?3)",
            rusqlite::params![node_id, canvas_id, node_type], |row| row.get(0),
        )?)
    }).await
}
