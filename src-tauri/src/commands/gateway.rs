use tauri::State;

use crate::AppState;
use crate::assets::model::Asset;
use crate::assets::service as assets_service;
use crate::error::{AppError, AppResult};
use crate::providers::gateway::{
    self, GatewayConfigInput, GatewayPublicConfig, ImageGenInput, ModelOption, TextResult,
};
use crate::util::{new_id, project_root};

#[tauri::command]
pub async fn gateway_get_config(state: State<'_, AppState>) -> AppResult<GatewayPublicConfig> {
    state
        .db
        .call(|conn| gateway::get_public_config(conn))
        .await
}

#[tauri::command]
pub async fn gateway_set_config(
    state: State<'_, AppState>,
    input: GatewayConfigInput,
) -> AppResult<GatewayPublicConfig> {
    state
        .db
        .call(move |conn| gateway::update_config(conn, input))
        .await
}

#[tauri::command]
pub async fn gateway_fetch_models() -> AppResult<Vec<ModelOption>> {
    let runtime = gateway::runtime();
    let key = runtime.api_key.unwrap_or_default();
    gateway::fetch_models(&runtime.config, &key).await
}

#[tauri::command]
pub async fn gateway_test_text(
    protocol: String,
    model: Option<String>,
    prompt: Option<String>,
) -> AppResult<TextResult> {
    let runtime = gateway::runtime();
    let key = runtime
        .api_key
        .filter(|key| !key.trim().is_empty())
        .ok_or_else(|| AppError::Validation("请先在设置中填写 API Key".into()))?;
    let model = model.unwrap_or_default();
    let prompt = prompt.unwrap_or_else(|| "用一句话介绍你自己".to_string());
    match protocol.as_str() {
        "openai" => gateway::chat_openai(&runtime.config, &key, &model, &prompt).await,
        "anthropic" => gateway::chat_anthropic(&runtime.config, &key, &model, &prompt).await,
        other => Err(AppError::Validation(format!(
            "不支持的文本接口协议：{other}"
        ))),
    }
}

/// 调用真实生图模型：提交异步任务 → 轮询 → 下载 → 写入项目并登记到素材库。
#[tauri::command]
pub async fn gateway_generate_image(
    state: State<'_, AppState>,
    project_id: String,
    input: ImageGenInput,
) -> AppResult<Vec<Asset>> {
    let runtime = gateway::runtime();
    let key = runtime
        .api_key
        .filter(|key| !key.trim().is_empty())
        .ok_or_else(|| AppError::Validation("请先在设置中填写 API Key".into()))?;

    let root = state
        .db
        .call({
            let pid = project_id.clone();
            move |conn| project_root(conn, &pid)
        })
        .await?;

    let emit = state.emit.clone();
    let on_progress = move |progress: gateway::ImageProgress| {
        let payload = serde_json::to_value(progress).unwrap_or(serde_json::Value::Null);
        emit("gateway-image-progress", payload);
    };
    let progress_sink: &(dyn Fn(gateway::ImageProgress) + Send + Sync) = &on_progress;
    let output = gateway::generate_image(&runtime.config, &key, &input, Some(progress_sink)).await?;
    if output.images.is_empty() {
        return Err(AppError::Validation("生图任务已完成，但没有返回图片".into()));
    }

    if let Ok(payload) = serde_json::to_value(gateway::ImageProgress::new(
        "saving",
        format!("正在保存 {} 张图片到素材库…", output.images.len()),
    )) {
        (state.emit)("gateway-image-progress", payload);
    }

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

    let mut relative_paths = Vec::with_capacity(output.images.len());
    for (index, image) in output.images.iter().enumerate() {
        let ext = gateway::image_extension(image);
        let relative = format!("assets/generated/image-{safe_task}-{index}.{ext}");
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
