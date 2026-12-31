//! 每条连接独立存放模型与密钥。默认路由只在新任务选择服务商时生效。
use std::sync::{Arc, LazyLock, RwLock};

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::gateway::{
    GatewayConfig, GatewayConfigInput, GatewayPublicConfig, PROVIDER_ID, normalize_base_url,
};
use super::{GenerationRequest, ProviderFailure};
use crate::error::{AppError, AppResult};
#[cfg(not(test))]
use crate::security as keychain;
use crate::util::{new_id, now_iso};

const ROUTES_KEY: &str = "gatewayRoutes";
const LEGACY_CONNECTION: &str = "provider-tokon";

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GatewayRoutes {
    pub openai: String,
    pub anthropic: String,
    pub image: String,
    pub video: String,
}

impl Default for GatewayRoutes {
    fn default() -> Self {
        Self {
            openai: PROVIDER_ID.into(),
            anthropic: PROVIDER_ID.into(),
            image: PROVIDER_ID.into(),
            video: PROVIDER_ID.into(),
        }
    }
}

impl GatewayRoutes {
    fn ids(&self) -> [&str; 4] {
        [&self.openai, &self.anthropic, &self.image, &self.video]
    }
}

#[derive(Serialize)]
pub struct GatewayList {
    providers: Vec<GatewayPublicConfig>,
    routes: GatewayRoutes,
}

// 不派生 Debug 或 Serialize，API Key 不得出现在输出里。
pub struct GatewayProvider {
    pub id: String,
    pub display_name: String,
    pub config: GatewayConfig,
    // provider_id 对外稳定，数据库行 id 在改址时更新，让历史任务拒绝误投。
    connection_id: String,
    api_key: Option<String>,
}

impl GatewayProvider {
    pub fn public(&self) -> GatewayPublicConfig {
        GatewayPublicConfig {
            id: self.id.clone(),
            display_name: self.display_name.clone(),
            config: self.config.clone(),
            has_key: self.api_key.is_some(),
            key_hint: self.api_key.as_deref().map(crate::security::mask_secret),
        }
    }

    pub fn key(&self) -> AppResult<&str> {
        self.api_key.as_deref().ok_or_else(|| {
            AppError::Validation(format!(
                "请先在设置中填写「{}」的 API Key",
                self.display_name
            ))
        })
    }

    pub(super) fn video_key(&self, request: &GenerationRequest) -> Result<&str, ProviderFailure> {
        let expected = request.params["connectionId"]
            .as_str()
            .unwrap_or(LEGACY_CONNECTION);
        if request.provider_id != self.id || expected != self.connection_id {
            return Err(ProviderFailure::new(
                "input",
                "该任务的供应商地址已变更，请确认后重新创建任务",
            ));
        }
        self.key()
            .map_err(|err| ProviderFailure::new("auth", err.to_string()))
    }
}

struct Catalog {
    providers: Vec<Arc<GatewayProvider>>,
    routes: GatewayRoutes,
}

impl Catalog {
    fn get(&self, id: &str) -> AppResult<Arc<GatewayProvider>> {
        self.providers
            .iter()
            .find(|p| p.id == id)
            .cloned()
            .ok_or_else(|| AppError::Validation(format!("供应商不存在或已删除：{id}，请重新选择")))
    }
}

// 正式启动时由 reload_runtime 用 SQLite 持久化内容原子替换。
static CATALOG: LazyLock<RwLock<Catalog>> = LazyLock::new(|| {
    RwLock::new(Catalog {
        providers: vec![Arc::new(GatewayProvider {
            id: PROVIDER_ID.into(),
            display_name: "Tokon 中转站".into(),
            config: GatewayConfig::default(),
            connection_id: LEGACY_CONNECTION.into(),
            api_key: None,
        })],
        routes: GatewayRoutes::default(),
    })
});

fn account(connection_id: &str) -> String {
    // 按连接而非名称隔离密钥。改址时使用新账号，进程中断也不会把新密钥配给旧地址。
    if connection_id == LEGACY_CONNECTION {
        "tokon.apiKey".into()
    } else {
        format!("{connection_id}.apiKey")
    }
}

pub fn reload_runtime(conn: &Connection) -> AppResult<()> {
    let routes: Option<String> = conn
        .query_row(
            "SELECT value FROM app_settings WHERE key = ?1",
            [ROUTES_KEY],
            |row| row.get(0),
        )
        .optional()?;
    let routes = routes
        .as_deref()
        .map(serde_json::from_str)
        .transpose()
        .map_err(|err| AppError::Internal(format!("供应商默认路由无效：{err}")))?
        .unwrap_or_default();
    let mut stmt = conn.prepare("SELECT id, provider_id, display_name, config FROM provider_configs WHERE enabled = 1 ORDER BY created_at, rowid")?;
    let mut rows = stmt.query([])?;
    let mut providers = Vec::new();
    while let Some(row) = rows.next()? {
        let connection_id: String = row.get(0)?;
        let id: String = row.get(1)?;
        let config: GatewayConfig = serde_json::from_str(&row.get::<_, String>(3)?)
            .map_err(|err| AppError::Internal(format!("供应商 {id} 配置无效：{err}")))?;
        let api_key = keychain::get_secret(&account(&connection_id)).unwrap_or_else(|err| {
            eprintln!("[gateway] 读取系统钥匙串失败：{err}");
            None
        });
        providers.push(Arc::new(GatewayProvider {
            id,
            display_name: row.get(2)?,
            config,
            connection_id,
            api_key,
        }));
    }
    // 升级前的任务没有接口快照，首次启动时补齐，避免编辑设置影响旧任务的轮询与重试。
    if let Some(legacy) = providers
        .iter()
        .find(|p| p.connection_id == LEGACY_CONNECTION)
    {
        conn.execute(
            "UPDATE generation_jobs SET params = json_set(params, '$.connectionId', ?2, '$.videoApi', ?3, '$.videoResolution', ?4)
             WHERE provider_id = ?1 AND status != 'succeeded' AND json_valid(params) AND json_type(params, '$.connectionId') IS NULL",
            params![legacy.id, legacy.connection_id, legacy.config.video_api, legacy.config.video_resolution],
        )?;
    }
    *CATALOG.write().unwrap() = Catalog { providers, routes };
    Ok(())
}

pub fn list() -> GatewayList {
    let catalog = CATALOG.read().unwrap();
    GatewayList {
        routes: catalog.routes.clone(),
        providers: catalog.providers.iter().map(|p| p.public()).collect(),
    }
}

pub(super) fn video_providers() -> Vec<Arc<GatewayProvider>> {
    let catalog = CATALOG.read().unwrap();
    let mut providers = catalog.providers.clone();
    providers.sort_by_key(|p| p.id != catalog.routes.video);
    providers
}

pub fn select(
    provider_id: Option<&str>,
    default: impl FnOnce(&GatewayRoutes) -> &str,
) -> AppResult<Arc<GatewayProvider>> {
    let catalog = CATALOG.read().unwrap();
    match provider_id {
        Some(id) => catalog.get(id),
        None => catalog.get(default(&catalog.routes)),
    }
}

pub fn set_routes(conn: &Connection, routes: GatewayRoutes) -> AppResult<()> {
    let mut catalog = CATALOG.write().unwrap();
    for id in routes.ids() {
        catalog.get(id)?;
    }
    let json = serde_json::to_string(&routes).map_err(|err| AppError::Internal(err.to_string()))?;
    crate::commands::settings::set(conn, ROUTES_KEY, &json)?;
    catalog.routes = routes;
    Ok(())
}

fn ensure_idle(conn: &Connection, id: &str) -> AppResult<()> {
    let active: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM generation_jobs WHERE provider_id = ?1 AND status IN ('queued', 'submitting', 'running', 'downloading', 'cancel_requested', 'unknown'))",
        [id], |row| row.get(0),
    )?;
    if active {
        return Err(AppError::Validation(
            "该供应商仍有未完成或待确认的视频任务。请先在任务中心核对并处理这些任务，再修改连接或删除供应商。".into(),
        ));
    }
    Ok(())
}

pub fn delete(conn: &mut Connection, id: &str) -> AppResult<()> {
    let mut catalog = CATALOG.write().unwrap();
    let provider = catalog.get(id)?;
    if id == PROVIDER_ID {
        return Err(AppError::Validation(
            "内置 Tokon 配置不能删除，可清除其 API Key".into(),
        ));
    }
    if catalog.routes.ids().contains(&id) {
        return Err(AppError::Validation(
            "请先将该供应商的默认任务改到其他供应商".into(),
        ));
    }
    ensure_idle(conn, id)?;
    let tx = conn.transaction()?;
    tx.execute("DELETE FROM provider_configs WHERE provider_id = ?1", [id])?;
    keychain::delete_secret(&account(&provider.connection_id))?;
    tx.commit()?;
    catalog.providers.retain(|p| p.id != id);
    Ok(())
}

fn clean_model(value: Option<String>, fallback: String) -> String {
    value.map_or(fallback, |model| model.trim().chars().take(200).collect())
}

pub fn update_config(
    conn: &mut Connection,
    input: GatewayConfigInput,
) -> AppResult<GatewayPublicConfig> {
    let mut catalog = CATALOG.write().unwrap();
    let requested_id = input.id.as_deref().unwrap_or(PROVIDER_ID);
    let previous = if requested_id.is_empty() {
        None
    } else {
        Some(catalog.get(requested_id)?)
    };
    let id = previous.as_ref().map_or_else(new_id, |p| p.id.clone());
    let display_name = input
        .display_name
        .or_else(|| previous.as_ref().map(|p| p.display_name.clone()))
        .unwrap_or_default()
        .trim()
        .to_string();
    if display_name.is_empty() || display_name.chars().count() > 80 {
        return Err(AppError::Validation(
            "请填写 1–80 个字符的供应商名称".into(),
        ));
    }
    if catalog
        .providers
        .iter()
        .any(|p| p.id != id && p.display_name.eq_ignore_ascii_case(&display_name))
    {
        return Err(AppError::Validation("已存在同名供应商，请更换名称".into()));
    }
    let mut config = previous
        .as_ref()
        .map(|p| p.config.clone())
        .unwrap_or_default();
    config.base_url = normalize_base_url(&input.base_url)?;
    config.text_model_openai = clean_model(input.text_model_openai, config.text_model_openai);
    config.text_model_anthropic =
        clean_model(input.text_model_anthropic, config.text_model_anthropic);
    config.image_model = clean_model(input.image_model, config.image_model);
    config.image_api = clean_model(input.image_api, config.image_api).to_lowercase();
    if !matches!(config.image_api.as_str(), "async" | "openai") {
        return Err(AppError::Validation(
            "imageApi 仅支持 async / openai".into(),
        ));
    }
    config.video_model = clean_model(input.video_model, config.video_model);
    config.video_resolution =
        clean_model(input.video_resolution, config.video_resolution).to_lowercase();
    config.video_api = clean_model(input.video_api, config.video_api).to_lowercase();
    if !["auto", "seedance", "happywan"].contains(&config.video_api.as_str()) {
        return Err(AppError::Validation(
            "videoApi 仅支持 auto / seedance / happywan".into(),
        ));
    }

    let new_key = input
        .api_key
        .as_deref()
        .map(str::trim)
        .filter(|k| !k.is_empty());
    if new_key.is_some_and(|k| k.chars().count() > 4096 || k.chars().any(char::is_control)) {
        return Err(AppError::Validation("API Key 过长或含控制字符".into()));
    }
    let clear = input.clear_key.unwrap_or(false);
    let address_changed = previous
        .as_ref()
        .is_some_and(|p| p.config.base_url != config.base_url);
    if address_changed || clear || new_key.is_some() {
        ensure_idle(conn, &id)?;
    }
    // 地址变更时必须核对钥匙串，启动时密钥读取失败也不能把旧密钥带到新地址。
    let old_account = previous
        .as_ref()
        .filter(|_| address_changed)
        .map(|p| account(&p.connection_id));
    if let Some(old) = &old_account
        && !clear
        && new_key.is_none()
        && (previous.as_ref().is_some_and(|p| p.api_key.is_some())
            || keychain::get_secret(old)?.is_some())
    {
        return Err(AppError::Validation(
            "更换 Base URL 时请重新填写 API Key 或先清除原密钥".into(),
        ));
    }

    let connection_id = match &previous {
        None => id.clone(),
        Some(_) if address_changed => new_id(),
        Some(old) => old.connection_id.clone(),
    };
    let account = account(&connection_id);
    let raw = serde_json::to_string(&config).map_err(|err| AppError::Internal(err.to_string()))?;
    let tx = conn.transaction()?;
    tx.execute(
        "INSERT INTO provider_configs (id, provider_id, display_name, enabled, config, created_at, updated_at)
         VALUES (?1, ?2, ?3, 1, ?4, ?5, ?5)
         ON CONFLICT(provider_id) DO UPDATE SET id = excluded.id, display_name = excluded.display_name,
           config = excluded.config, enabled = 1, updated_at = excluded.updated_at",
        params![connection_id, id, display_name, raw, now_iso()],
    )?;
    let api_key = if clear {
        if !address_changed {
            keychain::delete_secret(&account)?;
        }
        None
    } else if let Some(key) = new_key {
        keychain::set_secret(&account, key)?;
        Some(key.to_string())
    } else if !address_changed {
        previous.and_then(|p| p.api_key.clone())
    } else {
        None
    };
    if let Some(old) = old_account
        && (clear || new_key.is_some())
    {
        keychain::delete_secret(&old)?;
    }
    tx.commit()?;
    let provider = Arc::new(GatewayProvider {
        id,
        config,
        display_name,
        connection_id,
        api_key,
    });
    let public = provider.public();
    if let Some(slot) = catalog.providers.iter_mut().find(|p| p.id == provider.id) {
        *slot = provider;
    } else {
        catalog.providers.push(provider);
    }
    Ok(public)
}

/// 将接口、分辨率和连接标识固化到任务。密钥及地址均不进项目数据。
pub(crate) fn snapshot_video(provider_id: &str, params: &mut Value) -> AppResult<()> {
    if let Ok(provider) = CATALOG.read().unwrap().get(provider_id) {
        provider.key()?;
        params["connectionId"] = Value::String(provider.connection_id.clone());
        params["videoApi"] = Value::String(provider.config.video_api.clone());
        params["videoResolution"] = Value::String(provider.config.video_resolution.clone());
    }
    Ok(())
}

// 单元测试只使用内存密钥，避免读取或改写真实系统钥匙串。
#[cfg(test)]
mod keychain {
    use super::AppResult;
    use std::collections::HashMap;
    use std::sync::{LazyLock, Mutex};
    static KEYS: LazyLock<Mutex<HashMap<String, String>>> = LazyLock::new(Default::default);
    pub fn get_secret(id: &str) -> AppResult<Option<String>> {
        Ok(KEYS.lock().unwrap().get(id).cloned())
    }
    pub fn set_secret(id: &str, key: &str) -> AppResult<()> {
        KEYS.lock().unwrap().insert(id.into(), key.into());
        Ok(())
    }
    pub fn delete_secret(id: &str) -> AppResult<()> {
        KEYS.lock().unwrap().remove(id);
        Ok(())
    }
}

#[cfg(test)]
#[path = "catalog_tests.rs"]
mod tests;
