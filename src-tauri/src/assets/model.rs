use serde::{Deserialize, Serialize};

use crate::media::ffmpeg::MediaInfo;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Asset {
    pub id: String,
    pub project_id: String,
    pub name: String,
    pub kind: String,
    pub relative_path: String,
    pub content_hash: String,
    pub thumbnail_path: Option<String>,
    pub media_info: MediaInfo,
    pub tags: Vec<String>,
    pub group_name: String,
    pub favorite: bool,
    pub source: String,
    pub job_id: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    /// 项目根目录下的绝对路径，供前端预览使用。
    pub absolute_path: String,
    /// 缩略图 data URL（JPEG），便于界面直接渲染。
    pub thumbnail_data_url: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAssetInput {
    pub name: String,
    #[serde(default)]
    pub tags: Vec<String>,
}
