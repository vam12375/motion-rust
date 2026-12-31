use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager, Runtime, State, Window};
use tauri_plugin_dialog::DialogExt;

use crate::AppState;
use crate::error::{AppError, AppResult};
use crate::project::model::{CreateProjectInput, Project, UpdateProjectInput};
use crate::project::service;

#[tauri::command]
pub async fn projects_list(state: State<'_, AppState>) -> AppResult<Vec<Project>> {
    state.db.call(|conn| service::list(conn)).await
}

// 直接使用原生选择器，避免将所选父目录下的无关文件一起授权给媒体协议。
#[tauri::command]
pub async fn project_pick_location<R: Runtime>(window: Window<R>) -> AppResult<Option<PathBuf>> {
    let dialog = window.dialog().file().set_title("选择项目位置");
    #[cfg(any(windows, target_os = "macos"))]
    let dialog = dialog.set_parent(&window);
    dialog
        .blocking_pick_folder()
        .map(|folder| {
            folder
                .simplified()
                .into_path()
                .map_err(|_| AppError::Validation("请选择本机文件夹".into()))
        })
        .transpose()
}

fn allow_project_media<R: Runtime>(app: &AppHandle<R>, project: &Project) -> AppResult<()> {
    let root = Path::new(&project.root_dir);
    let scope = app.asset_protocol_scope();
    for child in ["assets", "exports"] {
        scope
            .allow_directory(root.join(child), true)
            .map_err(|err| AppError::Internal(format!("无法访问项目媒体：{err}")))?;
    }
    Ok(())
}

#[tauri::command]
pub async fn project_get<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    id: String,
) -> AppResult<Project> {
    let project = state.db.call(move |conn| service::get(conn, &id)).await?;
    if Path::new(&project.root_dir) != state.projects_root.join(&project.id) {
        allow_project_media(&app, &project)?;
    }
    Ok(project)
}

#[tauri::command]
pub async fn project_create<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    input: CreateProjectInput,
    parent_dir: Option<PathBuf>,
) -> AppResult<Project> {
    let projects_root = state.projects_root.clone();
    let custom = parent_dir.is_some();
    let project = state
        .db
        .call(move |conn| service::create_at(conn, &projects_root, input, parent_dir.as_deref()))
        .await?;
    if custom {
        allow_project_media(&app, &project)?;
    }
    Ok(project)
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

#[tauri::command]
pub async fn project_backup(
    state: State<'_, AppState>,
    id: String,
    destination: std::path::PathBuf,
) -> AppResult<std::path::PathBuf> {
    let (root, snapshot) = state
        .db
        .call(move |conn| crate::project::transfer::snapshot(conn, &id))
        .await?;
    tauri::async_runtime::spawn_blocking(move || snapshot.write(&root, &destination))
        .await
        .map_err(|err| crate::error::AppError::Internal(format!("项目备份线程失败：{err}")))?
}

#[tauri::command]
pub async fn project_restore(
    state: State<'_, AppState>,
    source: std::path::PathBuf,
) -> AppResult<Project> {
    let projects = state.projects_root.clone();
    let prepared = tauri::async_runtime::spawn_blocking(move || {
        crate::project::transfer::prepare_restore(&source, &projects)
    })
    .await
    .map_err(|err| crate::error::AppError::Internal(format!("项目导入线程失败：{err}")))??;
    state.db.call(move |conn| prepared.commit(conn)).await
}
