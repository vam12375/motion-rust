use std::fs;
use std::path::Path;
use std::time::Duration;

use crate::media::ffmpeg;
use crate::providers::{GenerationRequest, ProviderContext, ProviderFailure, VideoProvider};

/// 旧版本直接写最终文件，或应用可能在改名与登记之间退出。没有完工记录时需要能探测到视频。
pub(super) async fn complete(path: &Path, recorded: bool) -> bool {
    if !fs::symlink_metadata(path).is_ok_and(|info| info.is_file() && info.len() > 0) {
        return false;
    }
    let path = path.to_owned();
    tauri::async_runtime::spawn_blocking(move || match ffmpeg::probe_file(&path) {
        Ok(info) => info.width > 0 && info.height > 0 && info.duration > 0.0,
        Err(_) => recorded && !ffmpeg::ffprobe_available(),
    })
    .await
    .unwrap_or(false)
}

/// 同目录临时文件的扩展名也要保留，离线服务商据此选择封装格式。
pub(super) async fn download(
    provider: &dyn VideoProvider,
    ctx: &ProviderContext,
    remote_id: &str,
    request: &GenerationRequest,
    path: &Path,
) -> Result<(), ProviderFailure> {
    let partial = path.with_extension("part.mp4");
    let local_error = |err| ProviderFailure::new("storage", format!("保存视频失败：{err}"));
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(local_error)?;
    }
    // 上次退出留下的半成品不能当成下载结果。
    if let Err(err) = fs::remove_file(&partial)
        && err.kind() != std::io::ErrorKind::NotFound
    {
        return Err(local_error(err));
    }
    let result = tokio::time::timeout(
        Duration::from_secs(900),
        provider.download(ctx, remote_id, request, &partial),
    )
    .await
    .unwrap_or_else(|_| Err(ProviderFailure::new("network", "下载结果超时")));
    let result = match result {
        Ok(()) if complete(&partial, true).await => fs::rename(&partial, path).map_err(local_error),
        Ok(()) => Err(ProviderFailure::new(
            "download",
            "下载结果为空或无法读取视频，请恢复原任务以重新下载。",
        )),
        Err(err) => Err(err),
    };
    if result.is_err() {
        let _ = fs::remove_file(partial);
    }
    result
}
