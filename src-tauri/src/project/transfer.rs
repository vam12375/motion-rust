//! 可迁移的创作数据。只收集当前项目的业务对象与登记过的媒体，不复制整库、
//! API 配置或可再次派发的任务。媒体 I/O 始终在数据库锁外完成。
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::{Component, Path, PathBuf};

use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::assets::repository::{self as assets, AssetRow};
use crate::canvas::{model::CanvasGraph, service as canvas};
use crate::error::{AppError, AppResult};
use crate::project::{model, repository};
use crate::storyboard::{self, model::Storyboard};
use crate::timeline::{
    self,
    model::{TimelineLoad, TimelineSaveInput},
};
use crate::util::{new_id, now_iso, project_root, sanitize_filename};

const MAX_THUMB: u64 = 8 * 1024 * 1024;
const MANIFEST: &str = "motion-project.json";
const VERSION: u32 = 1;
const MAX_MANIFEST: u64 = 256 * 1024 * 1024;

/// 只清理本次操作以 create_dir 独占创建的目录。
pub(super) struct NewFolder {
    path: PathBuf,
    keep: bool,
}

impl NewFolder {
    pub(super) fn create(path: PathBuf) -> AppResult<Self> {
        fs::create_dir(&path)?;
        Ok(Self { path, keep: false })
    }

    pub(super) fn finish(mut self) -> PathBuf {
        self.keep = true;
        self.path.clone()
    }
}

impl Drop for NewFolder {
    fn drop(&mut self) {
        if !self.keep {
            let _ = fs::remove_dir_all(&self.path);
        }
    }
}

fn invalid(message: &str) -> AppError {
    AppError::Validation(message.into())
}

fn source_file(root: &Path, relative: &str) -> AppResult<File> {
    let mut path = root.to_path_buf();
    if relative.contains(['\\', ':']) {
        return Err(invalid("文件路径无效"));
    }
    for component in Path::new(relative).components() {
        let Component::Normal(part) = component else {
            return Err(invalid("文件路径超出目录范围"));
        };
        path.push(part);
        if fs::symlink_metadata(&path)?.file_type().is_symlink() {
            return Err(invalid("不支持通过符号链接复制文件"));
        }
    }
    if !path.is_file() || !path.canonicalize()?.starts_with(root.canonicalize()?) {
        return Err(invalid("文件不存在或位于目录之外"));
    }
    Ok(File::open(path)?)
}

/// 流式拷贝并同时校验原件，避免大型视频进入内存。
fn copy_media(root: &Path, row: &AssetRow, target: PathBuf) -> AppResult<String> {
    let mut input = source_file(root, &row.relative_path)
        .map_err(|err| invalid(&format!("无法读取「{}」：{err}", row.name)))?;
    let mut output = File::create_new(target)?;
    let mut hash = Sha256::new();
    let mut buf = vec![0u8; 256 * 1024];
    loop {
        let n = input.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
        output.write_all(&buf[..n])?;
    }
    output.sync_all()?;
    let actual = format!("{:x}", hash.finalize());
    if !row.content_hash.is_empty() && row.content_hash != actual {
        return Err(invalid(&format!(
            "「{}」校验失败，文件可能已损坏或被修改",
            row.name
        )));
    }
    Ok(actual)
}

fn extension(path: &str) -> String {
    Path::new(path)
        .extension()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty() && s.len() <= 16 && s.bytes().all(|c| c.is_ascii_alphanumeric()))
        .map(|ext| format!(".{ext}"))
        .unwrap_or_default()
}

pub fn selected_assets(
    conn: &Connection,
    project: &str,
    ids: &[String],
) -> AppResult<(PathBuf, Vec<AssetRow>)> {
    if ids.is_empty() || ids.iter().collect::<HashSet<_>>().len() != ids.len() {
        return Err(invalid("请至少选择一个素材，且不要重复选择"));
    }
    let root = project_root(conn, project)?;
    let mut rows = Vec::with_capacity(ids.len());
    for id in ids {
        let row = assets::get(conn, id)?;
        if row.project_id != project {
            return Err(invalid("请选择当前项目的素材"));
        }
        rows.push(row);
    }
    Ok((root, rows))
}

pub fn export(root: &Path, rows: Vec<AssetRow>, destination: &Path) -> AppResult<PathBuf> {
    let folder =
        NewFolder::create(destination.join(format!("MotionRust-素材-{}", &new_id()[..8])))?;
    for (i, asset) in rows.iter().enumerate() {
        let name = sanitize_filename(&asset.name)
            .chars()
            .take(54)
            .collect::<String>();
        let ext = extension(&asset.relative_path);
        let file = format!("{:03}-{name}{ext}", i + 1);
        copy_media(root, asset, folder.path.join(file))?;
    }
    Ok(folder.finish())
}

#[derive(Serialize, Deserialize)]
struct Canvas {
    name: String,
    graph: CanvasGraph,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    version: u32,
    name: String,
    aspect_ratio: String,
    assets: Vec<AssetRow>,
    canvases: Vec<Canvas>,
    storyboard: Storyboard,
    timeline: TimelineLoad,
}

pub fn snapshot(conn: &Connection, id: &str) -> AppResult<(PathBuf, Snapshot)> {
    let project = repository::get(conn, id)?;
    let mut canvases = Vec::new();
    for info in canvas::list_canvases(conn, id)? {
        canvases.push(Canvas {
            name: info.name,
            graph: canvas::load(conn, &info.id)?,
        });
    }
    let mut timeline = timeline::service::load(conn, id)?;
    for clip in &mut timeline.clips {
        clip.asset_absolute_path = None;
        clip.asset_relative_path = None;
    }
    Ok((
        project.root_dir.into(),
        Snapshot {
            version: VERSION,
            name: project.name,
            aspect_ratio: project.aspect_ratio,
            assets: assets::list(conn, id)?,
            canvases,
            storyboard: storyboard::service::load(conn, id)?,
            timeline,
        },
    ))
}

impl Snapshot {
    pub fn write(mut self, root: &Path, destination: &Path) -> AppResult<PathBuf> {
        if destination
            .canonicalize()?
            .starts_with(root.canonicalize()?)
        {
            return Err(invalid("请将备份保存在原项目目录之外"));
        }
        let name = sanitize_filename(&self.name)
            .chars()
            .take(42)
            .collect::<String>();
        let folder =
            NewFolder::create(destination.join(format!("MotionRust-{name}-{}", &new_id()[..8])))?;
        fs::create_dir(folder.path.join("media"))?;
        fs::create_dir(folder.path.join("thumbnails"))?;
        for (i, asset) in self.assets.iter_mut().enumerate() {
            let path = format!("media/{i}{}", extension(&asset.relative_path));
            asset.content_hash = copy_media(root, asset, folder.path.join(&path))?;
            asset.relative_path = path;
            asset.job_id = None;
            if let Some(thumb) = asset.thumbnail_path.take() {
                let target = format!("thumbnails/{i}.jpg");
                match source_file(root, &thumb) {
                    Ok(mut input) => {
                        if input.metadata()?.len() > MAX_THUMB {
                            return Err(invalid("缩略图过大"));
                        }
                        std::io::copy(
                            &mut input,
                            &mut File::create_new(folder.path.join(&target))?,
                        )?;
                        asset.thumbnail_path = Some(target);
                    }
                    Err(AppError::Io(err)) if err.kind() == std::io::ErrorKind::NotFound => (),
                    Err(err) => return Err(err),
                }
            }
        }
        let mut manifest = BufWriter::new(File::create_new(folder.path.join(MANIFEST))?);
        serde_json::to_writer(&mut manifest, &self)
            .map_err(|err| invalid(&format!("无法写入项目清单：{err}")))?;
        manifest.flush()?;
        manifest.get_ref().sync_all()?;
        if manifest.get_ref().metadata()?.len() > MAX_MANIFEST {
            return Err(invalid("备份清单超过 256 MiB"));
        }
        Ok(folder.finish())
    }
}

pub struct PreparedProject {
    project: model::Project,
    folder: NewFolder,
    contents: Snapshot,
}

type IdMap = HashMap<String, String>;

fn rekey(id: &mut String, map: &mut IdMap) -> AppResult<()> {
    if id.is_empty() || map.insert(id.clone(), new_id()).is_some() {
        return Err(invalid("项目清单包含重复或空白 ID"));
    }
    *id = map[id].clone();
    Ok(())
}

fn lookup(map: &IdMap, old: &str) -> AppResult<String> {
    map.get(old)
        .cloned()
        .ok_or_else(|| invalid("项目清单存在失效的引用"))
}

fn remap_node(data: &mut serde_json::Value, nodes: &IdMap, assets: &IdMap) -> AppResult<()> {
    let Some(fields) = data.as_object_mut() else {
        return Err(invalid("画布节点内容无效"));
    };
    fields.remove("jobId");
    fields.remove("batchId");
    if let Some(serde_json::Value::String(id)) = fields.get_mut("parentId") {
        *id = lookup(nodes, id)?;
    }
    if let Some(serde_json::Value::String(id)) = fields.get_mut("assetId")
        && !id.is_empty()
    {
        *id = lookup(assets, id)?;
    }
    if let Some(serde_json::Value::Array(history)) = fields.get_mut("history") {
        for item in history {
            if let Some(serde_json::Value::String(id)) = item.get_mut("assetId") {
                *id = lookup(assets, id)?;
            }
        }
    }
    Ok(())
}

fn remap(data: &mut Snapshot, assets: &IdMap, project: &str) -> AppResult<()> {
    for canvas in &mut data.canvases {
        let mut nodes = IdMap::new();
        for node in &mut canvas.graph.nodes {
            rekey(&mut node.id, &mut nodes)?;
        }
        for node in &mut canvas.graph.nodes {
            remap_node(&mut node.data, &nodes, assets)?;
        }
        for edge in &mut canvas.graph.edges {
            edge.id = new_id();
            edge.source = lookup(&nodes, &edge.source)?;
            edge.target = lookup(&nodes, &edge.target)?;
        }
    }
    let mut scenes = IdMap::new();
    for scene in &mut data.storyboard.scenes {
        rekey(&mut scene.id, &mut scenes)?;
        scene.project_id = project.into();
    }
    for shot in &mut data.storyboard.shots {
        shot.id = new_id();
        shot.project_id = project.into();
        if let Some(id) = &mut shot.scene_id {
            *id = lookup(&scenes, id)?;
        }
        shot.output_asset_id = shot
            .output_asset_id
            .as_ref()
            .and_then(|id| assets.get(id).cloned());
        if matches!(shot.status.as_str(), "queued" | "running" | "generating") {
            shot.status = "draft".into();
        }
    }
    for clip in &mut data.timeline.clips {
        clip.id = new_id();
        clip.project_id = project.into();
        if let Some(id) = &mut clip.asset_id {
            *id = lookup(assets, id)?;
        }
    }
    Ok(())
}

pub fn prepare_restore(source: &Path, projects: &Path) -> AppResult<PreparedProject> {
    let manifest = source_file(source, MANIFEST)
        .map_err(|_| invalid("请选择包含 motion-project.json 的项目备份文件夹"))?;
    if manifest.metadata()?.len() > MAX_MANIFEST {
        return Err(invalid("备份清单超过 256 MiB"));
    }
    let mut contents: Snapshot =
        serde_json::from_reader(BufReader::new(manifest.take(MAX_MANIFEST)))
            .map_err(|err| invalid(&format!("项目清单格式无效：{err}")))?;
    if contents.version != VERSION || contents.canvases.is_empty() {
        return Err(invalid("不支持此版本的项目备份或画布缺失"));
    }
    model::validate_aspect_ratio(&contents.aspect_ratio)?;
    let name = model::validate_name(&contents.name)?;
    let id = new_id();
    let folder = NewFolder::create(projects.join(&id))?;
    let now = now_iso();
    let project = model::Project {
        name: format!(
            "{}（恢复）",
            name.chars()
                .take(model::MAX_NAME_CHARS - 4)
                .collect::<String>()
        ),
        aspect_ratio: contents.aspect_ratio.clone(),
        root_dir: folder.path.to_string_lossy().into_owned(),
        created_at: now.clone(),
        updated_at: now,
        cover_asset_id: None,
        id,
    };
    for child in [
        "assets/imported",
        "assets/generated",
        "assets/thumbnails",
        "exports",
    ] {
        fs::create_dir_all(folder.path.join(child))?;
    }
    let mut assets = IdMap::new();
    for (i, asset) in contents.assets.iter_mut().enumerate() {
        rekey(&mut asset.id, &mut assets)?;
        asset.project_id = project.id.clone();
        asset.job_id = None;
        let ext = extension(&asset.relative_path);
        if asset.relative_path != format!("media/{i}{ext}") || asset.content_hash.len() != 64 {
            return Err(invalid("备份媒体路径或校验值无效"));
        }
        let dir = match asset.source.as_str() {
            "export" => "exports",
            "generated" => "assets/generated",
            "import" => "assets/imported",
            _ => return Err(invalid("不支持的素材来源")),
        };
        let path = format!("{dir}/{}{ext}", asset.id);
        copy_media(source, asset, folder.path.join(&path))?;
        asset.relative_path = path;
        if let Some(thumb) = &mut asset.thumbnail_path {
            if *thumb != format!("thumbnails/{i}.jpg") {
                return Err(invalid("缩略图路径无效"));
            }
            let mut input = source_file(source, thumb)?;
            if input.metadata()?.len() > MAX_THUMB {
                return Err(invalid("缩略图过大"));
            }
            *thumb = format!("assets/thumbnails/{}.jpg", asset.id);
            std::io::copy(&mut input, &mut File::create_new(folder.path.join(thumb))?)?;
        }
    }
    remap(&mut contents, &assets, &project.id)?;
    Ok(PreparedProject {
        project,
        folder,
        contents,
    })
}

impl PreparedProject {
    pub fn commit(self, conn: &mut Connection) -> AppResult<model::Project> {
        let tx = conn.transaction()?;
        repository::insert(&tx, &self.project)?;
        for asset in &self.contents.assets {
            assets::insert(&tx, asset)?;
        }
        for canvas in self.contents.canvases.iter().rev() {
            let new = canvas::create_canvas(&tx, &self.project.id, &canvas.name)?;
            canvas::bulk_insert_in_transaction(&tx, &new.id, &canvas.graph)?;
        }
        for scene in &self.contents.storyboard.scenes {
            storyboard::repository::insert_scene(&tx, scene)?;
        }
        for shot in &self.contents.storyboard.shots {
            storyboard::repository::insert_shot(&tx, shot)?;
        }
        let TimelineLoad { settings, clips } = self.contents.timeline;
        timeline::service::save_in_transaction(
            &tx,
            &self.project.id,
            TimelineSaveInput { settings, clips },
        )?;
        tx.commit()?;
        self.folder.finish();
        Ok(self.project)
    }
}
