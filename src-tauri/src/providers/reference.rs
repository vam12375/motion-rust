//! 首帧只接受当前项目中的素材 ID，不把路径或 Base64 存在任务参数里。
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};

use base64::Engine as _;
use rusqlite::Connection;
use sha2::{Digest, Sha256};

use crate::assets::repository;
use crate::error::{AppError, AppResult};
use crate::util::ensure_within;

const MAX_BYTES: u64 = 30_000_000;

#[derive(Clone, Debug)]
pub struct ReferenceImage {
    path: PathBuf,
    hash: String,
}

fn mime_type(bytes: &[u8]) -> AppResult<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Ok("image/png")
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Ok("image/jpeg")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Ok("image/webp")
    } else {
        Err(AppError::Validation(
            "首帧仅支持 PNG、JPEG、WebP 图片".into(),
        ))
    }
}

pub fn resolve(
    conn: &Connection,
    project_id: &str,
    root: &Path,
    asset_id: &str,
) -> AppResult<ReferenceImage> {
    let image = repository::get(conn, asset_id)?;
    if image.project_id != project_id || image.kind != "image" {
        return Err(AppError::Validation(
            "首帧必须是当前项目中的图片素材".into(),
        ));
    }
    let path = root
        .join(&image.relative_path)
        .canonicalize()
        .map_err(|_| AppError::Validation("找不到首帧图片文件，请重新导入".into()))?;
    ensure_within(&root.canonicalize()?, &path)?;
    let metadata = path.metadata()?;
    if !metadata.is_file() || !(12..MAX_BYTES).contains(&metadata.len()) {
        return Err(AppError::Validation(
            "首帧必须是小于 30 MB 的有效图片".into(),
        ));
    }
    let mut header = [0; 12];
    File::open(&path)?.read_exact(&mut header)?;
    mime_type(&header)?;
    Ok(ReferenceImage {
        path,
        hash: image.content_hash,
    })
}

impl ReferenceImage {
    pub fn data_url(self) -> AppResult<String> {
        let mut bytes = Vec::new();
        File::open(self.path)?
            .take(MAX_BYTES)
            .read_to_end(&mut bytes)?;
        if bytes.len() as u64 >= MAX_BYTES || format!("{:x}", Sha256::digest(&bytes)) != self.hash {
            return Err(AppError::Validation(
                "首帧文件已改变，请重新导入图片".into(),
            ));
        }
        let mime = mime_type(&bytes)?;
        Ok(format!(
            "data:{mime};base64,{}",
            base64::engine::general_purpose::STANDARD.encode(bytes)
        ))
    }
}
