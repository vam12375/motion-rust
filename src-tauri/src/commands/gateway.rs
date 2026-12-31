use tauri::State;

use crate::AppState;
use crate::assets::model::Asset;
use crate::assets::service as assets_service;
use crate::error::{AppError, AppResult};
use crate::providers::catalog::{self, GatewayList, GatewayRoutes};
use crate::providers::gateway::{
    self, GatewayConfigInput, GatewayPublicConfig, ImageGenInput, ModelOption, TextResult,
};
use crate::util::{new_id, project_root};

#[tauri::command]
pub fn gateway_list() -> GatewayList {
    catalog::list()
}

#[tauri::command]
pub async fn gateway_set_routes(
    state: State<'_, AppState>,
    routes: GatewayRoutes,
) -> AppResult<()> {
    state
        .db
        .call(move |conn| catalog::set_routes(conn, routes))
        .await
}

#[tauri::command]
pub async fn gateway_delete(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.db.call(move |conn| catalog::delete(conn, &id)).await
}

#[tauri::command]
pub fn gateway_get_config() -> AppResult<GatewayPublicConfig> {
    Ok(catalog::select(Some(gateway::PROVIDER_ID), |routes| &routes.openai)?.public())
}

#[tauri::command]
pub async fn gateway_set_config(
    state: State<'_, AppState>,
    input: GatewayConfigInput,
) -> AppResult<GatewayPublicConfig> {
    state
        .db
        .call(move |conn| catalog::update_config(conn, input))
        .await
}

#[tauri::command]
pub async fn gateway_fetch_models(provider_id: Option<String>) -> AppResult<Vec<ModelOption>> {
    let runtime = catalog::select(provider_id.as_deref(), |routes| &routes.openai)?;
    gateway::fetch_models(&runtime.config, runtime.key()?).await
}

#[tauri::command]
pub async fn gateway_test_text(
    provider_id: Option<String>,
    protocol: String,
    model: Option<String>,
    prompt: Option<String>,
) -> AppResult<TextResult> {
    let runtime = catalog::select(provider_id.as_deref(), |routes| {
        if protocol == "anthropic" {
            &routes.anthropic
        } else {
            &routes.openai
        }
    })?;
    let key = runtime.key()?;
    let model = model.unwrap_or_default();
    let prompt = prompt.unwrap_or_else(|| "用一句话介绍你自己".to_string());
    match protocol.as_str() {
        "openai" => gateway::chat_openai(&runtime.config, key, &model, &prompt).await,
        "anthropic" => gateway::chat_anthropic(&runtime.config, key, &model, &prompt).await,
        other => Err(AppError::Validation(format!(
            "不支持的文本接口协议：{other}"
        ))),
    }
}

/// 调用生图模型，接收同步结果或轮询异步任务，写入项目并登记到素材库。
#[tauri::command]
pub async fn gateway_generate_image(
    state: State<'_, AppState>,
    project_id: String,
    provider_id: Option<String>,
    request_id: Option<String>,
    input: ImageGenInput,
) -> AppResult<Vec<Asset>> {
    let runtime = catalog::select(provider_id.as_deref(), |routes| &routes.image)?;
    let key = runtime.key()?;

    let root = state
        .db
        .call({
            let pid = project_id.clone();
            move |conn| project_root(conn, &pid)
        })
        .await?;

    let emit = state.emit.clone();
    let on_progress = move |progress: gateway::ImageProgress| {
        if let Ok(mut payload) = serde_json::to_value(progress) {
            payload["requestId"] = serde_json::json!(request_id);
            emit("gateway-image-progress", payload);
        }
    };
    let progress_sink: &(dyn Fn(gateway::ImageProgress) + Send + Sync) = &on_progress;
    let output = gateway::generate_image(&runtime.config, key, &input, Some(progress_sink)).await?;
    if output.images.is_empty() {
        return Err(AppError::Validation(
            "生图任务已完成，但没有返回图片".into(),
        ));
    }

    on_progress(gateway::ImageProgress::new(
        "saving",
        format!("正在保存 {} 张图片到素材库…", output.images.len()),
    ));

    let task_ref = output.task_id.clone().unwrap_or_else(new_id);
    let safe_task: String = task_ref
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric() || *ch == '-' || *ch == '_')
        .take(24)
        .collect();
    let safe_task = if safe_task.is_empty() {
        "image".to_string()
    } else {
        safe_task
    };

    // 远端任务号只在对应供应商内唯一，使用独立本地文件名，避免覆盖其他结果。
    let generation_id = new_id();
    let mut relative_paths = Vec::with_capacity(output.images.len());
    for (index, image) in output.images.iter().enumerate() {
        let ext = gateway::image_extension(image);
        let relative = format!("assets/generated/image-{generation_id}-{index}.{ext}");
        let absolute = root.join(&relative);
        if let Some(parent) = absolute.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::write(&absolute, &image.bytes)?;
        relative_paths.push(relative);
    }

    let mut assets = Vec::with_capacity(relative_paths.len());
    for relative in relative_paths {
        let pid = project_id.clone();
        let job_ref = safe_task.clone();
        let root_clone = root.clone();
        let rel_clone = relative.clone();
        // ffprobe / 缩略图生成属于重 I/O，放在数据库锁外执行。
        let row = tauri::async_runtime::spawn_blocking(move || {
            assets_service::prepare_generated(&root_clone, &pid, &job_ref, &rel_clone)
        })
        .await
        .map_err(|err| AppError::Internal(format!("后台任务执行失败：{err}")))??;
        let root_clone = root.clone();
        let asset = state
            .db
            .call(move |conn| assets_service::insert_prepared_row(conn, &root_clone, row))
            .await?;
        assets.push(asset);
    }
    state.queue.notify_project(&project_id);
    Ok(assets)
}
