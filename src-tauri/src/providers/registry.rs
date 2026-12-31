use std::collections::HashMap;
use std::sync::{Arc, OnceLock, RwLock};

use crate::providers::catalog;
use crate::providers::types::{ModelCapability, ProviderInfo, VideoProvider};

fn registry() -> &'static RwLock<HashMap<String, Arc<dyn VideoProvider>>> {
    static PROVIDERS: OnceLock<RwLock<HashMap<String, Arc<dyn VideoProvider>>>> = OnceLock::new();
    PROVIDERS.get_or_init(|| RwLock::new(HashMap::new()))
}

pub fn all() -> Vec<Arc<dyn VideoProvider>> {
    let mut providers: Vec<Arc<dyn VideoProvider>> = catalog::video_providers()
        .into_iter()
        .map(|provider| provider as Arc<dyn VideoProvider>)
        .collect();
    if let Ok(guard) = registry().read() {
        providers.extend(guard.values().cloned());
    }
    providers
}

pub fn get(id: &str) -> Option<Arc<dyn VideoProvider>> {
    if let Ok(provider) = catalog::select(Some(id), |routes| &routes.video) {
        return Some(provider);
    }
    registry().read().ok()?.get(id).cloned()
}

pub fn list_info() -> Vec<ProviderInfo> {
    all().iter().map(|provider| provider.info()).collect()
}

pub fn find_model(provider_id: &str, model_id: &str) -> Option<ModelCapability> {
    let provider = get(provider_id)?;
    provider
        .info()
        .models
        .into_iter()
        .find(|model| model.id == model_id)
}

pub fn default_provider_and_model() -> (String, String) {
    catalog::select(None, |routes| &routes.video)
        .map(|provider| (provider.id.clone(), provider.config.video_model.clone()))
        .unwrap_or_default()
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
        register_test_provider("mock", Arc::new(crate::providers::mock::MockProvider));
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
