use std::collections::HashMap;
use std::sync::{Arc, OnceLock, RwLock};

use crate::providers::gateway::{self, TokonVideoProvider};
use crate::providers::types::{ModelCapability, ProviderInfo, VideoProvider};

fn registry() -> &'static RwLock<HashMap<String, Arc<dyn VideoProvider>>> {
    static PROVIDERS: OnceLock<RwLock<HashMap<String, Arc<dyn VideoProvider>>>> = OnceLock::new();
    PROVIDERS.get_or_init(|| {
        let mut map: HashMap<String, Arc<dyn VideoProvider>> = HashMap::new();
        map.insert(
            gateway::PROVIDER_ID.to_string(),
            Arc::new(TokonVideoProvider),
        );
        RwLock::new(map)
    })
}

pub fn all() -> Vec<Arc<dyn VideoProvider>> {
    let Ok(guard) = registry().read() else {
        return Vec::new();
    };
    let mut entries: Vec<(String, Arc<dyn VideoProvider>)> = guard
        .iter()
        .map(|(id, provider)| (id.clone(), provider.clone()))
        .collect();
    entries.sort_by(|a, b| a.0.cmp(&b.0));
    entries.into_iter().map(|(_, provider)| provider).collect()
}

pub fn get(id: &str) -> Option<Arc<dyn VideoProvider>> {
    registry().read().ok()?.get(id).cloned()
}

pub fn list_info() -> Vec<ProviderInfo> {
    let mut list: Vec<ProviderInfo> = all().iter().map(|provider| provider.info()).collect();
    list.sort_by(|a, b| a.id.cmp(&b.id));
    list
}

pub fn find_model(provider_id: &str, model_id: &str) -> Option<ModelCapability> {
    let provider = get(provider_id)?;
    provider
        .info()
        .models
        .into_iter()
        .find(|model| model.id == model_id)
}

/// 默认服务商与模型：取当前已配置的 Tokon 视频模型；未配置时返回空字符串，
/// 由调用方给出明确的配置引导错误。
pub fn default_provider_and_model() -> (String, String) {
    let config = gateway::runtime().config;
    let model = config.video_model.trim();
    if model.is_empty() {
        (String::new(), String::new())
    } else {
        (gateway::PROVIDER_ID.to_string(), model.to_string())
    }
}

/// 测试辅助：注册额外服务商（例如离线 Mock），正式运行时不会调用。
#[doc(hidden)]
pub fn register_test_provider(id: &str, provider: Arc<dyn VideoProvider>) {
    if let Ok(mut guard) = registry().write() {
        guard.insert(id.to_string(), provider);
    }
}

/// 测试辅助：注册离线 Mock 服务商。
#[doc(hidden)]
pub fn register_mock_for_tests() {
    if get("mock").is_none() {
        register_test_provider(
            "mock",
            Arc::new(crate::providers::mock::MockProvider),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokon_provider_is_registered() {
        let providers = list_info();
        assert!(providers.iter().any(|item| item.id == "tokon"));
        assert!(get("tokon").is_some());
        assert!(find_model("tokon", "missing").is_none());
    }
}
