use tauri::State;

use crate::AppState;
use crate::error::AppResult;
use crate::storyboard::model::{Scene, SceneInput, Shot, ShotInput, Storyboard};
use crate::storyboard::service;

#[tauri::command]
pub async fn storyboard_load(
    state: State<'_, AppState>,
    project_id: String,
) -> AppResult<Storyboard> {
    state
        .db
        .call(move |conn| service::load(conn, &project_id))
        .await
}

#[tauri::command]
pub async fn scene_create(
    state: State<'_, AppState>,
    project_id: String,
    input: SceneInput,
) -> AppResult<Scene> {
    state
        .db
        .call(move |conn| service::create_scene(conn, &project_id, input))
        .await
}

#[tauri::command]
pub async fn scene_update(
    state: State<'_, AppState>,
    id: String,
    input: SceneInput,
) -> AppResult<Scene> {
    state
        .db
        .call(move |conn| service::update_scene(conn, &id, input))
        .await
}

#[tauri::command]
pub async fn scene_delete(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state
        .db
        .call(move |conn| service::delete_scene(conn, &id))
        .await
}

#[tauri::command]
pub async fn shot_create(
    state: State<'_, AppState>,
    project_id: String,
    input: ShotInput,
) -> AppResult<Shot> {
    state
        .db
        .call(move |conn| service::create_shot(conn, &project_id, input))
        .await
}

#[tauri::command]
pub async fn shot_update(
    state: State<'_, AppState>,
    id: String,
    input: ShotInput,
) -> AppResult<Shot> {
    state
        .db
        .call(move |conn| service::update_shot(conn, &id, input))
        .await
}

#[tauri::command]
pub async fn shot_delete(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state
        .db
        .call(move |conn| service::delete_shot(conn, &id))
        .await
}

#[tauri::command]
pub async fn shots_import(
    state: State<'_, AppState>,
    project_id: String,
    format: String,
    content: String,
) -> AppResult<Vec<Shot>> {
    state
        .db
        .call(move |conn| service::import_shots(conn, &project_id, &format, &content))
        .await
}

#[tauri::command]
pub async fn shots_export(
    state: State<'_, AppState>,
    project_id: String,
    format: String,
) -> AppResult<String> {
    state
        .db
        .call(move |conn| service::export_shots(conn, &project_id, &format))
        .await
}
