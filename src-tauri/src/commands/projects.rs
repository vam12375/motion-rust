use tauri::State;

use crate::AppState;
use crate::error::AppResult;
use crate::project::model::{CreateProjectInput, Project, UpdateProjectInput};
use crate::project::service;

#[tauri::command]
pub async fn projects_list(state: State<'_, AppState>) -> AppResult<Vec<Project>> {
    state.db.call(|conn| service::list(conn)).await
}

#[tauri::command]
pub async fn project_get(state: State<'_, AppState>, id: String) -> AppResult<Project> {
    state.db.call(move |conn| service::get(conn, &id)).await
}

#[tauri::command]
pub async fn project_create(
    state: State<'_, AppState>,
    input: CreateProjectInput,
) -> AppResult<Project> {
    let projects_root = state.projects_root.clone();
    state
        .db
        .call(move |conn| service::create(conn, &projects_root, input))
        .await
}

#[tauri::command]
pub async fn project_update(
    state: State<'_, AppState>,
    id: String,
    input: UpdateProjectInput,
) -> AppResult<Project> {
    state
        .db
        .call(move |conn| service::update(conn, &id, input))
        .await
}

#[tauri::command]
pub async fn project_delete(state: State<'_, AppState>, id: String) -> AppResult<()> {
    let projects_root = state.projects_root.clone();
    state
        .db
        .call(move |conn| service::delete(conn, &projects_root, &id))
        .await
}
