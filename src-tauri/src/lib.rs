pub mod assets;
pub mod batch;
pub mod canvas;
pub mod commands;
pub mod error;
pub mod media;
pub mod project;
pub mod providers;
pub mod queue;
pub mod security;
pub mod storage;
pub mod storyboard;
pub mod timeline;
pub mod util;

use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;

use chrono::{Local, Timelike};
use tauri::window::Color;
use tauri::{Emitter, Manager, Theme};

use crate::queue::service::{EventEmitter, QueueService};
use crate::storage::db::Db;

pub struct AppState {
    pub db: Db,
    pub data_dir: PathBuf,
    pub projects_root: PathBuf,
    pub queue: Arc<QueueService>,
    pub emit: EventEmitter,
}

const DAY_START_HOUR: u32 = 6;
const DAY_END_HOUR: u32 = 18;

/// 解析应用主题：手动偏好优先，否则按本地时间（06:00–18:00 日间）自动选择。
/// 与前端 src/app/theme.ts 的规则保持一致。
fn resolve_theme(preference: Option<&str>, hour: u32) -> Theme {
    match preference {
        Some("light") => Theme::Light,
        Some("dark") => Theme::Dark,
        _ if (DAY_START_HOUR..DAY_END_HOUR).contains(&hour) => Theme::Light,
        _ => Theme::Dark,
    }
}

/// 与前端 --color-base / index.html 首帧背景保持一致，避免窗口圆角与边缘露出异色。
fn theme_background(theme: Theme) -> Color {
    if theme == Theme::Light {
        Color(246, 247, 250, 255)
    } else {
        Color(17, 19, 25, 255)
    }
}

/// 启动时在首帧渲染前同步原生标题栏与窗口底色，避免浅色界面配深色标题栏的黑边。
fn sync_startup_window_chrome(app: &tauri::App, settings: &HashMap<String, String>) {
    let theme = resolve_theme(
        settings.get("theme").map(String::as_str),
        Local::now().hour(),
    );
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_theme(Some(theme));
        let _ = window.set_background_color(Some(theme_background(theme)));
    }
}

/// 注册所有 Tauri 命令，供正式运行与 IPC 测试共用。
pub fn configure<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    builder.invoke_handler(tauri::generate_handler![
        commands::app::app_info,
        commands::app::app_diagnostics,
        commands::projects::projects_list,
        commands::projects::project_get,
        commands::projects::project_pick_location,
        commands::projects::project_create,
        commands::projects::project_update,
        commands::projects::project_delete,
        commands::projects::project_backup,
        commands::projects::project_restore,
        commands::settings::settings_get,
        commands::settings::setting_set,
        commands::canvas::canvases_list,
        commands::canvas::canvas_create,
        commands::canvas::canvas_rename,
        commands::canvas::canvas_delete,
        commands::canvas::canvas_load,
        commands::canvas::canvas_save,
        commands::canvas::canvas_save_viewport,
        commands::canvas::canvas_meta,
        commands::canvas::canvas_viewport,
        commands::canvas::canvas_selection_edges,
        commands::canvas::canvas_has_node,
        commands::canvas::canvas_workflow_inputs,
        commands::canvas::canvas_write_output,
        commands::canvas::canvas_overview,
        commands::canvas::canvas_search,
        commands::canvas::canvas_apply_patch,
        commands::canvas::canvas_bulk_insert,
        commands::canvas::canvas_stress_seed,
        commands::gateway::gateway_list,
        commands::gateway::gateway_set_routes,
        commands::gateway::gateway_delete,
        commands::gateway::gateway_get_config,
        commands::gateway::gateway_set_config,
        commands::gateway::gateway_fetch_models,
        commands::gateway::gateway_test_text,
        commands::gateway::gateway_generate_image,
        commands::storyboard::storyboard_load,
        commands::storyboard::scene_create,
        commands::storyboard::scene_update,
        commands::storyboard::scene_delete,
        commands::storyboard::shot_create,
        commands::storyboard::shot_update,
        commands::storyboard::shot_delete,
        commands::storyboard::shots_import,
        commands::storyboard::shots_export,
        commands::batch::batches_list,
        commands::batch::batch_detail,
        commands::batch::batch_create,
        commands::batch::batch_create_from_shots,
        commands::batch::batch_cancel,
        commands::batch::batch_retry_failed,
        commands::batch::batch_delete,
        commands::jobs::providers_list,
        commands::jobs::jobs_list,
        commands::jobs::job_detail,
        commands::jobs::job_cancel,
        commands::jobs::job_retry,
        commands::jobs::job_regenerate,
        commands::jobs::job_reconcile,
        commands::jobs::queue_pause,
        commands::jobs::queue_status,
        commands::assets::assets_list,
        commands::assets::assets_import,
        commands::assets::asset_thumbnail,
        commands::assets::asset_waveform,
        commands::assets::asset_update,
        commands::assets::asset_delete,
        commands::assets::assets_organize,
        commands::assets::assets_export,
        commands::timeline::timeline_load,
        commands::timeline::timeline_save,
        commands::timeline::timeline_export,
        commands::timeline::exports_list,
    ])
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    configure(tauri::Builder::default().plugin(tauri_plugin_dialog::init()))
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            fs::create_dir_all(&data_dir)?;

            let db = Db::open(&data_dir.join("motion.db"))?;
            let projects_root = data_dir.join("projects");
            fs::create_dir_all(&projects_root)?;

            let settings = db.with_conn(|conn| crate::commands::settings::get_all(conn))?;
            sync_startup_window_chrome(app, &settings);

            // 启动恢复：上次退出时仍处于提交中的任务无法确认远端状态，标记为 unknown 避免重复提交。
            db.with_conn(|conn| crate::queue::repository::recover_interrupted(conn))?;
            db.with_conn(|conn| crate::timeline::repository::recover_interrupted_exports(conn))?;
            db.with_conn(|conn| crate::providers::catalog::reload_runtime(conn))?;

            let handle = app.handle().clone();
            let emit: EventEmitter = Arc::new(move |event, payload| {
                let _ = handle.emit(event, payload);
            });
            let queue = Arc::new(QueueService::new(db.clone(), emit.clone()));
            queue.start();

            app.manage(AppState {
                db,
                data_dir,
                projects_root,
                queue,
                emit,
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn theme_resolution_prefers_manual_preference_then_local_time() {
        assert_eq!(resolve_theme(Some("light"), 23), Theme::Light);
        assert_eq!(resolve_theme(Some("dark"), 9), Theme::Dark);
        assert_eq!(resolve_theme(None, 6), Theme::Light);
        assert_eq!(resolve_theme(Some("auto"), 17), Theme::Light);
        assert_eq!(resolve_theme(Some("auto"), 18), Theme::Dark);
        assert_eq!(resolve_theme(None, 5), Theme::Dark);
    }
}
