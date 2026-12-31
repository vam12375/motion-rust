use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

pub const ASPECT_RATIOS: [&str; 5] = ["16:9", "9:16", "1:1", "4:3", "21:9"];
pub const MAX_NAME_CHARS: usize = 80;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    pub aspect_ratio: String,
    pub root_dir: String,
    pub created_at: String,
    pub updated_at: String,
    /// 仅在项目列表中查询。按需读取缩略图，不随项目传输媒体内容。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_asset_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateProjectInput {
    pub name: String,
    pub aspect_ratio: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProjectInput {
    pub name: String,
    pub aspect_ratio: String,
}

pub fn validate_name(name: &str) -> AppResult<String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(AppError::Validation("项目名称不能为空".into()));
    }
    if trimmed.chars().count() > MAX_NAME_CHARS {
        return Err(AppError::Validation(format!(
            "项目名称不能超过 {MAX_NAME_CHARS} 个字符"
        )));
    }
    Ok(trimmed.to_string())
}

pub fn validate_aspect_ratio(aspect_ratio: &str) -> AppResult<()> {
    if ASPECT_RATIOS.contains(&aspect_ratio) {
        Ok(())
    } else {
        Err(AppError::Validation(format!(
            "不支持的画幅：{aspect_ratio}"
        )))
    }
}
