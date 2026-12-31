use std::collections::HashSet;

use rusqlite::Connection;

use crate::canvas::model::{
    CanvasEdge, CanvasGraph, CanvasMeta, CanvasNode, CanvasPatch, CanvasPatchResult,
    CanvasSearchHit, CanvasSummary, CanvasViewportData, NODE_TYPES, Viewport, ViewportQuery,
};
use crate::canvas::repository;
use crate::error::{AppError, AppResult};
use crate::util::project_root;

const MAX_GRAPH_NODES: usize = 2000;
const MAX_GRAPH_EDGES: usize = 5000;
const MAX_PATCH_NODES: usize = 5000;
const MAX_PATCH_EDGES: usize = 10_000;
const MAX_PATCH_DELETES: usize = 20_000;
const MAX_BULK_NODES: usize = 200_000;
const MAX_BULK_EDGES: usize = 400_000;

fn validate_node(node: &CanvasNode) -> AppResult<()> {
    if node.id.trim().is_empty() {
        return Err(AppError::Validation("节点 id 不能为空".into()));
    }
    if !NODE_TYPES.contains(&node.node_type.as_str()) {
        return Err(AppError::Validation(format!(
            "不支持的节点类型：{}",
            node.node_type
        )));
    }
    if !node.position.x.is_finite() || !node.position.y.is_finite() {
        return Err(AppError::Validation("节点坐标无效".into()));
    }
    if let Some(width) = node.width
        && (!width.is_finite() || width < 0.0)
    {
        return Err(AppError::Validation("节点宽度无效".into()));
    }
    if let Some(height) = node.height
        && (!height.is_finite() || height < 0.0)
    {
        return Err(AppError::Validation("节点高度无效".into()));
    }
    Ok(())
}

fn validate_edge_shape(edge: &CanvasEdge) -> AppResult<()> {
    if edge.id.trim().is_empty() {
        return Err(AppError::Validation("连线 id 不能为空".into()));
    }
    if edge.source.trim().is_empty() || edge.target.trim().is_empty() {
        return Err(AppError::Validation("连线端点不能为空".into()));
    }
    Ok(())
}

fn validate_graph_limits<'a>(
    nodes: &'a [CanvasNode],
    edges: &'a [CanvasEdge],
    max_nodes: usize,
    max_edges: usize,
) -> AppResult<HashSet<&'a str>> {
    if nodes.len() > max_nodes {
        return Err(AppError::Validation(format!(
            "画布节点数量不能超过 {max_nodes} 个"
        )));
    }
    if edges.len() > max_edges {
        return Err(AppError::Validation(format!(
            "画布连线数量不能超过 {max_edges} 条"
        )));
    }

    let mut ids: HashSet<&str> = HashSet::with_capacity(nodes.len());
    for node in nodes {
        validate_node(node)?;
        if !ids.insert(node.id.as_str()) {
            return Err(AppError::Validation(format!("节点 id 重复：{}", node.id)));
        }
    }

    let mut edge_ids: HashSet<&str> = HashSet::with_capacity(edges.len());
    for edge in edges {
        validate_edge_shape(edge)?;
        if !edge_ids.insert(edge.id.as_str()) {
            return Err(AppError::Validation(format!("连线 id 重复：{}", edge.id)));
        }
    }
    Ok(ids)
}

fn validate_graph(graph: &CanvasGraph) -> AppResult<()> {
    let ids = validate_graph_limits(&graph.nodes, &graph.edges, MAX_GRAPH_NODES, MAX_GRAPH_EDGES)?;
    for edge in &graph.edges {
        if !ids.contains(edge.source.as_str()) || !ids.contains(edge.target.as_str()) {
            return Err(AppError::Validation("连线引用了不存在的节点".into()));
        }
    }
    if let Some(viewport) = &graph.viewport
        && (!viewport.zoom.is_finite() || viewport.zoom <= 0.0)
    {
        return Err(AppError::Validation("画布缩放比例无效".into()));
    }
    Ok(())
}

fn node_exists(conn: &Connection, canvas_id: &str, node_id: &str) -> AppResult<bool> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM canvas_nodes WHERE id = ?1 AND canvas_id = ?2)",
        rusqlite::params![node_id, canvas_id],
        |row| row.get(0),
    )?;
    Ok(exists)
}

pub fn load(conn: &Connection, canvas_id: &str) -> AppResult<CanvasGraph> {
    repository::get_canvas(conn, canvas_id)?;
    Ok(CanvasGraph {
        nodes: repository::load_nodes(conn, canvas_id)?,
        edges: repository::load_edges(conn, canvas_id)?,
        viewport: repository::load_viewport(conn, canvas_id)?,
    })
}

/* ------------------------------ 画布库 ------------------------------ */

pub fn list_canvases(conn: &Connection, project_id: &str) -> AppResult<Vec<CanvasSummary>> {
    project_root(conn, project_id)?;
    repository::list_canvases(conn, project_id)
}

pub fn create_canvas(conn: &Connection, project_id: &str, name: &str) -> AppResult<CanvasSummary> {
    project_root(conn, project_id)?;
    let name = validate_canvas_name(name)?;
    repository::insert_canvas(conn, project_id, &name)
}

pub fn rename_canvas(conn: &Connection, id: &str, name: &str) -> AppResult<CanvasSummary> {
    let name = validate_canvas_name(name)?;
    repository::rename_canvas(conn, id, &name)
}

pub fn delete_canvas(conn: &mut Connection, id: &str) -> AppResult<()> {
    let canvas = repository::get_canvas(conn, id)?;
    let remaining = repository::list_canvases(conn, &canvas.project_id)?;
    if remaining.len() <= 1 {
        return Err(AppError::Validation("至少保留一个画布".into()));
    }
    let tx = conn.transaction()?;
    repository::delete_canvas(&tx, id)?;
    tx.commit()?;
    Ok(())
}

fn validate_canvas_name(name: &str) -> AppResult<String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(AppError::Validation("画布名称不能为空".into()));
    }
    if trimmed.chars().count() > 60 {
        return Err(AppError::Validation("画布名称不能超过 60 个字符".into()));
    }
    Ok(trimmed.to_string())
}

/// 整图保存（小图/旧前端路径）。改为差量写入：只删除缺失项、更新变化项，
/// 不再每次清空全部节点与连线。
pub fn save(conn: &mut Connection, canvas_id: &str, graph: &CanvasGraph) -> AppResult<()> {
    let canvas = repository::get_canvas(conn, canvas_id)?;
    validate_graph(graph)?;

    let tx = conn.transaction()?;
    let existing_nodes = repository::load_node_ids(&tx, canvas_id)?;
    let kept_nodes: HashSet<&str> = graph.nodes.iter().map(|node| node.id.as_str()).collect();
    for id in &existing_nodes {
        if !kept_nodes.contains(id.as_str()) {
            repository::delete_node(&tx, canvas_id, id)?;
        }
    }
    for node in &graph.nodes {
        repository::upsert_node(&tx, &canvas, node)?;
    }

    let existing_edges = repository::load_edge_ids(&tx, canvas_id)?;
    let kept_edges: HashSet<&str> = graph.edges.iter().map(|edge| edge.id.as_str()).collect();
    for id in &existing_edges {
        if !kept_edges.contains(id.as_str()) {
            // 节点删除可能已通过外键级联清理了这条连线。
            repository::delete_edge(&tx, canvas_id, id)?;
        }
    }
    for edge in &graph.edges {
        repository::upsert_edge(&tx, &canvas, edge)?;
    }

    if let Some(viewport) = &graph.viewport {
        repository::save_viewport(&tx, canvas_id, viewport)?;
    }
    repository::touch_canvas(&tx, canvas_id)?;
    tx.commit()?;
    Ok(())
}

pub fn save_viewport(conn: &Connection, canvas_id: &str, viewport: &Viewport) -> AppResult<()> {
    repository::get_canvas(conn, canvas_id)?;
    if !viewport.zoom.is_finite() || viewport.zoom <= 0.0 {
        return Err(AppError::Validation("画布缩放比例无效".into()));
    }
    repository::save_viewport(conn, canvas_id, viewport)
}

pub fn meta(conn: &Connection, canvas_id: &str) -> AppResult<CanvasMeta> {
    repository::get_canvas(conn, canvas_id)?;
    Ok(CanvasMeta {
        node_count: repository::node_count(conn, canvas_id)?,
        edge_count: repository::edge_count(conn, canvas_id)?,
        viewport: repository::load_viewport(conn, canvas_id)?,
        bounds: repository::bounds(conn, canvas_id)?,
    })
}

pub fn viewport(
    conn: &Connection,
    canvas_id: &str,
    query: ViewportQuery,
) -> AppResult<CanvasViewportData> {
    repository::get_canvas(conn, canvas_id)?;
    if !query.min_x.is_finite()
        || !query.min_y.is_finite()
        || !query.max_x.is_finite()
        || !query.max_y.is_finite()
    {
        return Err(AppError::Validation("视口坐标无效".into()));
    }
    if query.max_x < query.min_x || query.max_y < query.min_y {
        return Err(AppError::Validation("视口范围无效".into()));
    }
    repository::query_viewport(conn, canvas_id, &query)
}

/// 模板只保留内部连线，撤销删除需要所有关联连线。超出写入上限时不能返回截断的快照。
pub fn selection_edges(
    conn: &Connection,
    canvas_id: &str,
    node_ids: &[String],
    include_external: bool,
) -> AppResult<Vec<CanvasEdge>> {
    let canvas = repository::get_canvas(conn, canvas_id)?;
    let limit = if include_external {
        MAX_PATCH_EDGES
    } else {
        MAX_GRAPH_EDGES
    };
    let edges = repository::selection_edges(conn, &canvas, node_ids, include_external, limit + 1)?;
    if edges.len() > limit {
        return Err(AppError::Validation(
            "所选节点关联的连线过多，请缩小选区".into(),
        ));
    }
    Ok(edges)
}

/// 将生成结果的素材信息写回画布节点（节点 id 全局唯一，按项目校验归属）。
pub fn attach_asset(
    conn: &Connection,
    project_id: &str,
    node_id: &str,
    asset_id: &str,
    asset_name: &str,
) -> AppResult<bool> {
    project_root(conn, project_id)?;
    repository::attach_asset(conn, project_id, node_id, asset_id, asset_name)
}

pub fn search(
    conn: &Connection,
    canvas_id: &str,
    query: &str,
    limit: Option<u32>,
) -> AppResult<Vec<CanvasSearchHit>> {
    repository::get_canvas(conn, canvas_id)?;
    let query = query.trim();
    if query.is_empty() {
        return Ok(Vec::new());
    }
    let limit = limit.unwrap_or(30).clamp(1, 100) as i64;
    repository::search(conn, canvas_id, query, limit)
}

pub fn overview(
    conn: &Connection,
    canvas_id: &str,
    max_points: Option<u32>,
) -> AppResult<Vec<crate::canvas::model::NodePoint>> {
    repository::get_canvas(conn, canvas_id)?;
    let max_points = max_points.unwrap_or(1500).clamp(1, 5000) as i64;
    repository::overview(conn, canvas_id, max_points)
}

/// 增量应用节点/连线修改。用于大画布上的拖动、编辑、创建、删除。
pub fn apply_patch(
    conn: &mut Connection,
    canvas_id: &str,
    patch: &CanvasPatch,
) -> AppResult<CanvasPatchResult> {
    let canvas = repository::get_canvas(conn, canvas_id)?;
    if patch.upsert_nodes.len() > MAX_PATCH_NODES {
        return Err(AppError::Validation(format!(
            "单次最多更新 {MAX_PATCH_NODES} 个节点"
        )));
    }
    if patch.upsert_edges.len() > MAX_PATCH_EDGES {
        return Err(AppError::Validation(format!(
            "单次最多更新 {MAX_PATCH_EDGES} 条连线"
        )));
    }
    if patch.delete_node_ids.len() + patch.delete_edge_ids.len() > MAX_PATCH_DELETES {
        return Err(AppError::Validation("单次删除数量过多".into()));
    }

    let mut seen_nodes = HashSet::with_capacity(patch.upsert_nodes.len());
    for node in &patch.upsert_nodes {
        validate_node(node)?;
        if !seen_nodes.insert(node.id.as_str()) {
            return Err(AppError::Validation(format!("节点 id 重复：{}", node.id)));
        }
    }
    let mut seen_edges = HashSet::with_capacity(patch.upsert_edges.len());
    for edge in &patch.upsert_edges {
        validate_edge_shape(edge)?;
        if !seen_edges.insert(edge.id.as_str()) {
            return Err(AppError::Validation(format!("连线 id 重复：{}", edge.id)));
        }
    }

    let tx = conn.transaction()?;

    let mut nodes_deleted = 0usize;
    for id in &patch.delete_node_ids {
        if repository::delete_node(&tx, canvas_id, id)? {
            nodes_deleted += 1;
        }
    }
    let mut nodes_upserted = 0usize;
    for node in &patch.upsert_nodes {
        repository::upsert_node(&tx, &canvas, node)?;
        nodes_upserted += 1;
    }
    let mut edges_upserted = 0usize;
    for edge in &patch.upsert_edges {
        let source_ok =
            seen_nodes.contains(edge.source.as_str()) || node_exists(&tx, canvas_id, &edge.source)?;
        let target_ok =
            seen_nodes.contains(edge.target.as_str()) || node_exists(&tx, canvas_id, &edge.target)?;
        if !source_ok || !target_ok {
            return Err(AppError::Validation(format!(
                "连线 {} 引用了不存在的节点",
                edge.id
            )));
        }
        repository::upsert_edge(&tx, &canvas, edge)?;
        edges_upserted += 1;
    }
    let mut edges_deleted = 0usize;
    for id in &patch.delete_edge_ids {
        if repository::delete_edge(&tx, canvas_id, id)? {
            edges_deleted += 1;
        }
    }

    repository::touch_canvas(&tx, canvas_id)?;
    tx.commit()?;
    Ok(CanvasPatchResult {
        nodes_upserted,
        nodes_deleted,
        edges_upserted,
        edges_deleted,
    })
}

/// 批量插入/覆盖节点与连线（导入、性能压测、从旧版数据迁移）。
pub fn bulk_insert(
    conn: &mut Connection,
    canvas_id: &str,
    graph: &CanvasGraph,
) -> AppResult<CanvasPatchResult> {
    let tx = conn.transaction()?;
    let result = bulk_insert_in_transaction(&tx, canvas_id, graph)?;
    tx.commit()?;
    Ok(result)
}

/// 允许项目还原时与其他画布、素材、时间线共用一个事务。
pub(crate) fn bulk_insert_in_transaction(
    tx: &rusqlite::Transaction<'_>,
    canvas_id: &str,
    graph: &CanvasGraph,
) -> AppResult<CanvasPatchResult> {
    let canvas = repository::get_canvas(tx, canvas_id)?;
    let batch_ids =
        validate_graph_limits(&graph.nodes, &graph.edges, MAX_BULK_NODES, MAX_BULK_EDGES)?;
    if let Some(viewport) = &graph.viewport
        && (!viewport.zoom.is_finite() || viewport.zoom <= 0.0)
    {
        return Err(AppError::Validation("画布缩放比例无效".into()));
    }

    for edge in &graph.edges {
        for endpoint in [&edge.source, &edge.target] {
            if !batch_ids.contains(endpoint.as_str()) && !node_exists(tx, canvas_id, endpoint)? {
                return Err(AppError::Validation(format!(
                    "连线 {} 引用了不存在的节点：{endpoint}",
                    edge.id
                )));
            }
        }
    }

    for node in &graph.nodes {
        repository::upsert_node(tx, &canvas, node)?;
    }
    for edge in &graph.edges {
        repository::upsert_edge(tx, &canvas, edge)?;
    }
    if let Some(viewport) = &graph.viewport {
        repository::save_viewport(tx, canvas_id, viewport)?;
    }
    repository::touch_canvas(tx, canvas_id)?;
    Ok(CanvasPatchResult {
        nodes_upserted: graph.nodes.len(),
        nodes_deleted: 0,
        edges_upserted: graph.edges.len(),
        edges_deleted: 0,
    })
}

/// 生成用于性能验证的网格节点（不包含连线），上限 200,000。
pub fn seed_stress(
    conn: &mut Connection,
    canvas_id: &str,
    count: u32,
) -> AppResult<CanvasPatchResult> {
    let count = count.clamp(1, MAX_BULK_NODES as u32) as usize;
    let cols = (count as f64).sqrt().ceil().max(1.0) as usize;
    const SPACING_X: f64 = 280.0;
    const SPACING_Y: f64 = 160.0;
    const KINDS: [&str; 9] = [
        "text",
        "image",
        "video",
        "character",
        "scene",
        "shot",
        "imageGen",
        "videoGen",
        "group",
    ];

    let nodes: Vec<CanvasNode> = (0..count)
        .map(|index| {
            let col = index % cols;
            let row = index / cols;
            let kind = KINDS[index % KINDS.len()];
            CanvasNode {
                id: format!("stress-{index}"),
                node_type: kind.to_string(),
                position: crate::canvas::model::Point {
                    x: col as f64 * SPACING_X,
                    y: row as f64 * SPACING_Y,
                },
                width: None,
                height: None,
                data: serde_json::json!({ "text": format!("节点 {index}"), "kind": kind }),
            }
        })
        .collect();

    let graph = CanvasGraph {
        nodes,
        edges: Vec::new(),
        viewport: None,
    };
    bulk_insert(conn, canvas_id, &graph)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::canvas::model::{CanvasEdge, CanvasNode, Point};
    use crate::project::model::CreateProjectInput;
    use crate::project::service as project_service;
    use crate::storage::db::Db;
    use crate::util::new_id;
    use std::time::Instant;

    fn setup() -> (Db, String, std::path::PathBuf) {
        let db = Db::open_in_memory().unwrap();
        let temp = std::env::temp_dir().join(format!("motion-rust-canvas-{}", new_id()));
        std::fs::create_dir_all(&temp).unwrap();
        let project = db
            .with_conn(|conn| {
                project_service::create(
                    conn,
                    &temp,
                    CreateProjectInput {
                        name: "画布测试".into(),
                        aspect_ratio: "16:9".into(),
                    },
                )
            })
            .unwrap();
        let root = std::path::PathBuf::from(&project.root_dir);
        let canvas_id = db
            .with_conn(|conn| list_canvases(conn, &project.id))
            .unwrap()
            .into_iter()
            .next()
            .expect("默认画布")
            .id;
        (db, canvas_id, root)
    }

    fn node(id: &str, node_type: &str) -> CanvasNode {
        CanvasNode {
            id: id.into(),
            node_type: node_type.into(),
            position: Point { x: 10.0, y: 20.0 },
            width: None,
            height: None,
            data: serde_json::json!({ "text": "hello" }),
        }
    }

    #[test]
    fn workflow_reads_only_ancestors_and_merges_late_outputs() {
        use crate::canvas::workflow::{inputs, write_output};
        let (db, canvas_id, root) = setup();
        let graph = CanvasGraph {
            nodes: vec![
                node("a", "textGen"),
                node("b", "imageGen"),
                node("c", "videoGen"),
                node("d", "videoGen"),
            ],
            edges: [("a", "b"), ("b", "c"), ("a", "d"), ("b", "a")]
                .into_iter()
                .map(|(source, target)| CanvasEdge {
                    id: format!("{source}-{target}"),
                    source: source.into(),
                    target: target.into(),
                    source_handle: None,
                    target_handle: None,
                    edge_type: "reference".into(),
                })
                .collect(),
            viewport: None,
        };
        db.with_conn(|conn| {
            save(conn, &canvas_id, &graph)?;
            let subgraph = inputs(conn, &canvas_id, &["c".into()])?;
            assert_eq!(subgraph.nodes.len(), 3);
            assert_eq!(subgraph.edges.len(), 3);
            assert!(!subgraph.nodes.iter().any(|node| node.id == "d"));
            let output = serde_json::json!({ "result": "回填", "text": "旧值", "history": [1,2,3,4,5,6,7,8,9] });
            write_output(conn, &canvas_id, "a", output.clone())?;
            let saved = load(conn, &canvas_id)?;
            let data = &saved.nodes.iter().find(|node| node.id == "a").unwrap().data;
            assert_eq!(data["text"], "hello");
            assert_eq!(data["result"], "回填");
            assert_eq!(data["history"][0], 2);
            assert!(write_output(conn, &canvas_id, "b", output.clone()).is_err());
            assert!(write_output(conn, &canvas_id, "gone", output).is_err());
            Ok(())
        }).unwrap();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn saves_and_reloads_graph() {
        let (db, canvas_id, root) = setup();
        let graph = CanvasGraph {
            nodes: vec![node("n1", "text"), node("n2", "videoGen")],
            edges: vec![CanvasEdge {
                id: "e1".into(),
                source: "n1".into(),
                source_handle: None,
                target: "n2".into(),
                target_handle: None,
                edge_type: "reference".into(),
            }],
            viewport: Some(Viewport {
                x: 12.0,
                y: -4.0,
                zoom: 1.25,
            }),
        };

        db.with_conn(|conn| save(conn, &canvas_id, &graph)).unwrap();
        let loaded = db.with_conn(|conn| load(conn, &canvas_id)).unwrap();
        assert_eq!(loaded.nodes.len(), 2);
        assert_eq!(loaded.edges.len(), 1);
        assert_eq!(loaded.nodes[1].node_type, "videoGen");
        assert_eq!(loaded.nodes[0].data["text"], "hello");
        let viewport = loaded.viewport.unwrap();
        assert!((viewport.zoom - 1.25).abs() < 1e-9);

        // 再次保存会整体替换旧图。
        let smaller = CanvasGraph {
            nodes: vec![node("n3", "group")],
            edges: vec![],
            viewport: None,
        };
        db.with_conn(|conn| save(conn, &canvas_id, &smaller))
            .unwrap();
        let loaded = db.with_conn(|conn| load(conn, &canvas_id)).unwrap();
        assert_eq!(loaded.nodes.len(), 1);
        assert_eq!(loaded.nodes[0].id, "n3");
        assert!(loaded.edges.is_empty());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_dangling_edge_and_unknown_type() {
        let (db, canvas_id, root) = setup();
        let bad_edge = CanvasGraph {
            nodes: vec![node("n1", "text")],
            edges: vec![CanvasEdge {
                id: "e1".into(),
                source: "n1".into(),
                source_handle: None,
                target: "missing".into(),
                target_handle: None,
                edge_type: "reference".into(),
            }],
            viewport: None,
        };
        assert!(
            db.with_conn(|conn| save(conn, &canvas_id, &bad_edge))
                .is_err()
        );

        let bad_type = CanvasGraph {
            nodes: vec![node("n1", "unknown")],
            edges: vec![],
            viewport: None,
        };
        assert!(
            db.with_conn(|conn| save(conn, &canvas_id, &bad_type))
                .is_err()
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn incremental_patch_keeps_spatial_index_in_sync() {
        let (db, canvas_id, root) = setup();
        let graph = CanvasGraph {
            nodes: vec![
                node("n1", "text"),
                CanvasNode {
                    id: "n2".into(),
                    node_type: "scene".into(),
                    position: Point { x: 500.0, y: 500.0 },
                    width: Some(220.0),
                    height: Some(90.0),
                    data: serde_json::json!({}),
                },
            ],
            edges: vec![],
            viewport: None,
        };
        db.with_conn(|conn| save(conn, &canvas_id, &graph)).unwrap();

        let mut moved = node("n1", "text");
        moved.position = Point {
            x: 1000.0,
            y: 1000.0,
        };
        let result = db
            .with_conn(|conn| {
                apply_patch(
                    conn,
                    &canvas_id,
                    &CanvasPatch {
                        upsert_nodes: vec![moved],
                        delete_node_ids: vec!["n2".into()],
                        upsert_edges: vec![CanvasEdge {
                            id: "e1".into(),
                            source: "n1".into(),
                            source_handle: None,
                            target: "n1".into(),
                            target_handle: None,
                            edge_type: "reference".into(),
                        }],
                        delete_edge_ids: vec![],
                    },
                )
            })
            .unwrap();
        assert_eq!(result.nodes_upserted, 1);
        assert_eq!(result.nodes_deleted, 1);
        assert_eq!(result.edges_upserted, 1);

        // 旧位置已无节点
        let old = db
            .with_conn(|conn| {
                viewport(
                    conn,
                    &canvas_id,
                    ViewportQuery {
                        min_x: 0.0,
                        min_y: 0.0,
                        max_x: 300.0,
                        max_y: 300.0,
                        max_nodes: None,
                        include_edges: Some(false),
                        max_edges: None,
                        include_overview: None,
                        include_counts: None,
                    },
                )
            })
            .unwrap();
        assert_eq!(old.in_view_nodes, 0);
        assert!(old.nodes.is_empty());

        // 新位置可见，且空间索引与记录一致
        let current = db
            .with_conn(|conn| {
                viewport(
                    conn,
                    &canvas_id,
                    ViewportQuery {
                        min_x: 900.0,
                        min_y: 900.0,
                        max_x: 1300.0,
                        max_y: 1300.0,
                        max_nodes: None,
                        include_edges: None,
                        max_edges: None,
                        include_overview: None,
                        include_counts: None,
                    },
                )
            })
            .unwrap();
        assert_eq!(current.in_view_nodes, 1);
        assert_eq!(current.nodes.len(), 1);
        assert_eq!(current.nodes[0].id, "n1");
        assert_eq!(current.edges.len(), 1);

        let meta = db.with_conn(|conn| meta(conn, &canvas_id)).unwrap();
        assert_eq!(meta.node_count, 1);
        assert_eq!(meta.edge_count, 1);
        let bounds = meta.bounds.unwrap();
        assert!((bounds.min_x - 1000.0).abs() < 1e-6);
        assert!((bounds.max_x - 1220.0).abs() < 1e-6);

        // 删除节点会级联清理连线与空间索引
        db.with_conn(|conn| {
            apply_patch(
                conn,
                &canvas_id,
                &CanvasPatch {
                    upsert_nodes: vec![],
                    delete_node_ids: vec!["n1".into()],
                    upsert_edges: vec![],
                    delete_edge_ids: vec![],
                },
            )
        })
        .unwrap();
        let after = db
            .with_conn(|conn| {
                viewport(
                    conn,
                    &canvas_id,
                    ViewportQuery {
                        min_x: 0.0,
                        min_y: 0.0,
                        max_x: 5000.0,
                        max_y: 5000.0,
                        max_nodes: None,
                        include_edges: None,
                        max_edges: None,
                        include_overview: None,
                        include_counts: None,
                    },
                )
            })
            .unwrap();
        assert_eq!(after.total_nodes, 0);
        assert_eq!(after.total_edges, 0);
        assert!(after.nodes.is_empty());
        assert!(after.edges.is_empty());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn patch_rejects_dangling_edge() {
        let (db, canvas_id, root) = setup();
        let result = db.with_conn(|conn| {
            apply_patch(
                conn,
                &canvas_id,
                &CanvasPatch {
                    upsert_nodes: vec![],
                    delete_node_ids: vec![],
                    upsert_edges: vec![CanvasEdge {
                        id: "e1".into(),
                        source: "a".into(),
                        source_handle: None,
                        target: "b".into(),
                        target_handle: None,
                        edge_type: "reference".into(),
                    }],
                    delete_edge_ids: vec![],
                },
            )
        });
        assert!(result.is_err());
        let meta = db.with_conn(|conn| meta(conn, &canvas_id)).unwrap();
        assert_eq!(meta.edge_count, 0);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn searches_nodes_by_text_and_coordinates() {
        let (db, canvas_id, root) = setup();
        let graph = CanvasGraph {
            nodes: vec![
                CanvasNode {
                    id: "n-neon".into(),
                    node_type: "text".into(),
                    position: Point { x: 120.0, y: 80.0 },
                    width: None,
                    height: None,
                    data: serde_json::json!({ "text": "夜晚霓虹街道" }),
                },
                CanvasNode {
                    id: "n-prompt".into(),
                    node_type: "videoGen".into(),
                    position: Point { x: 600.0, y: 300.0 },
                    width: None,
                    height: None,
                    data: serde_json::json!({ "prompt": "霓虹灯下的雨夜" }),
                },
                node("n-other", "scene"),
            ],
            edges: vec![],
            viewport: None,
        };
        db.with_conn(|conn| save(conn, &canvas_id, &graph)).unwrap();
        let hits = db
            .with_conn(|conn| search(conn, &canvas_id, "霓虹", None))
            .unwrap();
        assert_eq!(hits.len(), 2);
        assert!(
            hits.iter()
                .any(|hit| hit.id == "n-neon" && hit.summary == "夜晚霓虹街道")
        );
        let prompt_hit = hits.iter().find(|hit| hit.id == "n-prompt").unwrap();
        assert!((prompt_hit.x - 600.0).abs() < 1e-6);
        assert!((prompt_hit.y - 300.0).abs() < 1e-6);
        assert_eq!(prompt_hit.node_type, "videoGen");

        // 通配符按字面量处理
        let wildcard = db
            .with_conn(|conn| search(conn, &canvas_id, "霓虹%", None))
            .unwrap();
        assert!(wildcard.is_empty());
        let empty = db
            .with_conn(|conn| search(conn, &canvas_id, "   ", None))
            .unwrap();
        assert!(empty.is_empty());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn backfills_generated_asset_into_canvas_node() {
        let (db, canvas_id, root) = setup();
        let project_id = db
            .with_conn(|conn| {
                Ok::<_, crate::error::AppError>(
                    repository::get_canvas(conn, &canvas_id)?.project_id,
                )
            })
            .unwrap();
        let graph = CanvasGraph {
            nodes: vec![CanvasNode {
                id: "gen-1".into(),
                node_type: "videoGen".into(),
                position: Point { x: 10.0, y: 10.0 },
                width: None,
                height: None,
                data: serde_json::json!({ "prompt": "海边日落", "kind": "videoGen" }),
            }],
            edges: vec![],
            viewport: None,
        };
        db.with_conn(|conn| save(conn, &canvas_id, &graph)).unwrap();
        let attached = db
            .with_conn(|conn| attach_asset(conn, &project_id, "gen-1", "asset-9", "生成片段"))
            .unwrap();
        assert!(attached);
        let loaded = db.with_conn(|conn| load(conn, &canvas_id)).unwrap();
        assert_eq!(loaded.nodes[0].data["assetId"], "asset-9");
        assert_eq!(loaded.nodes[0].data["name"], "生成片段");
        assert_eq!(loaded.nodes[0].data["prompt"], "海边日落");
        let history = loaded.nodes[0].data["history"].as_array().unwrap();
        assert_eq!(history.len(), 1);
        assert_eq!(history[0]["assetId"], "asset-9");
        let missing = db
            .with_conn(|conn| attach_asset(conn, &project_id, "missing", "a", "b"))
            .unwrap();
        assert!(!missing);
        let _ = std::fs::remove_dir_all(&root);
    }

    /// 10 万节点 + 约 20 万连线：视口查询与边查询性能。
    #[test]
    fn handles_100k_nodes_with_edges_viewport_query() {
        let (db, canvas_id, root) = setup();
        let project_id = db
            .with_conn(|conn| {
                Ok::<_, crate::error::AppError>(
                    repository::get_canvas(conn, &canvas_id)?.project_id,
                )
            })
            .unwrap();
        let count = 100_000u32;
        db.with_conn(|conn| seed_stress(conn, &canvas_id, count))
            .unwrap();
        let cols = (count as f64).sqrt().ceil() as usize;
        let insert_started = Instant::now();
        db.with_conn(|conn| {
            let tx = conn.transaction()?;
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO canvas_edges (id, project_id, canvas_id, source_node_id, source_handle, target_node_id, target_handle, edge_type, created_at)
                     VALUES (?1, ?2, ?3, ?4, NULL, ?5, NULL, 'reference', '2026-01-01T00:00:00.000Z')",
                )?;
                let mut edges = 0usize;
                for index in 0..count as usize {
                    let col = index % cols;
                    let row = index / cols;
                    if col + 1 < cols && index + 1 < count as usize {
                        stmt.execute(rusqlite::params![
                            format!("e-{index}-r"),
                            project_id,
                            canvas_id,
                            format!("stress-{index}"),
                            format!("stress-{}", index + 1)
                        ])?;
                        edges += 1;
                    }
                    if row + 1 < cols {
                        let down = index + cols;
                        if down < count as usize {
                            stmt.execute(rusqlite::params![
                                format!("e-{index}-d"),
                                project_id,
                                canvas_id,
                                format!("stress-{index}"),
                                format!("stress-{down}")
                            ])?;
                            edges += 1;
                        }
                    }
                }
                eprintln!("insert {edges} edges: {:?}", insert_started.elapsed());
            }
            tx.commit()?;
            Ok(())
        })
        .unwrap();

        let local_started = Instant::now();
        let local = db
            .with_conn(|conn| {
                viewport(
                    conn,
                    &canvas_id,
                    ViewportQuery {
                        min_x: 1000.0,
                        min_y: 1000.0,
                        max_x: 2920.0,
                        max_y: 2080.0,
                        max_nodes: Some(500),
                        include_edges: Some(true),
                        max_edges: Some(2000),
                        include_overview: None,
                        include_counts: Some(true),
                    },
                )
            })
            .unwrap();
        let local_elapsed = local_started.elapsed();
        eprintln!(
            "viewport+edges query (100k nodes, 200k edges): {:?}, nodes={} edges={}",
            local_elapsed,
            local.nodes.len(),
            local.edges.len()
        );
        assert!(local.in_view_nodes > 0);
        assert!(!local.edges.is_empty());
        assert!(local.edges.len() <= 2000);

        let full_started = Instant::now();
        let full = db
            .with_conn(|conn| {
                viewport(
                    conn,
                    &canvas_id,
                    ViewportQuery {
                        min_x: -10_000.0,
                        min_y: -10_000.0,
                        max_x: 1_000_000.0,
                        max_y: 1_000_000.0,
                        max_nodes: Some(300),
                        include_edges: Some(true),
                        max_edges: Some(2000),
                        include_overview: None,
                        include_counts: None,
                    },
                )
            })
            .unwrap();
        eprintln!(
            "full viewport+edges query: {:?}, edges={}",
            full_started.elapsed(),
            full.edges.len()
        );
        assert_eq!(full.nodes.len(), 300);
        assert!(
            local_elapsed.as_millis() < 2000,
            "viewport edge query too slow: {local_elapsed:?}"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    /// 100,000 节点：批量写入、视口查询（含截断）与概览采样。
    #[test]
    fn handles_100k_nodes_with_viewport_queries() {
        let (db, canvas_id, root) = setup();
        let count = 100_000u32;

        let insert_started = Instant::now();
        let inserted = db
            .with_conn(|conn| seed_stress(conn, &canvas_id, count))
            .unwrap();
        let insert_elapsed = insert_started.elapsed();
        assert_eq!(inserted.nodes_upserted, count as usize);
        eprintln!("seed {count} nodes: {insert_elapsed:?}");

        let meta = db.with_conn(|conn| meta(conn, &canvas_id)).unwrap();
        assert_eq!(meta.node_count, count as i64);
        assert!(meta.bounds.is_some());

        // 放大后的局部视口：只返回视口内节点。
        let query_started = Instant::now();
        let local = db
            .with_conn(|conn| {
                viewport(
                    conn,
                    &canvas_id,
                    ViewportQuery {
                        min_x: 1000.0,
                        min_y: 1000.0,
                        max_x: 2920.0,
                        max_y: 2080.0,
                        max_nodes: Some(500),
                        include_edges: None,
                        max_edges: None,
                        include_overview: None,
                        include_counts: None,
                    },
                )
            })
            .unwrap();
        let local_elapsed = query_started.elapsed();
        eprintln!("viewport query (100k nodes): {local_elapsed:?}");
        assert!(local.in_view_nodes > 0);
        assert_eq!(local.nodes.len() as i64, local.in_view_nodes);
        assert!(!local.truncated);
        for node in &local.nodes {
            assert!(node.position.x <= 2920.0);
            assert!(node.position.x + 220.0 >= 1000.0);
            assert!(node.position.y <= 2080.0);
            assert!(node.position.y + 90.0 >= 1000.0);
        }

        // 缩小到全景：结果被截断，同时返回概览采样点。
        let far = db
            .with_conn(|conn| {
                viewport(
                    conn,
                    &canvas_id,
                    ViewportQuery {
                        min_x: -10_000.0,
                        min_y: -10_000.0,
                        max_x: 1_000_000.0,
                        max_y: 1_000_000.0,
                        max_nodes: Some(300),
                        include_edges: None,
                        max_edges: None,
                        include_overview: Some(true),
                        include_counts: Some(true),
                    },
                )
            })
            .unwrap();
        assert_eq!(far.in_view_nodes, count as i64);
        assert_eq!(far.total_nodes, count as i64);
        assert_eq!(far.nodes.len(), 300);
        assert!(far.truncated);
        assert!(!far.overview.is_empty());
        assert!(far.overview.len() <= 1500);

        let overview_started = Instant::now();
        let overview = db
            .with_conn(|conn| overview(conn, &canvas_id, None))
            .unwrap();
        eprintln!(
            "overview query (100k nodes): {:?}",
            overview_started.elapsed()
        );
        assert!(!overview.is_empty());
        assert!(overview.len() <= 1500);

        // 交互级延迟目标（debug 构建下仍应远低于此宽松上限）。
        assert!(
            local_elapsed.as_millis() < 100,
            "viewport query took too long: {local_elapsed:?}"
        );

        let _ = std::fs::remove_dir_all(&root);
    }
}

#[cfg(test)]
mod canvas_library_tests {
    use super::*;
    use crate::project::model::CreateProjectInput;
    use crate::project::service as project_service;
    use crate::storage::db::Db;
    use crate::util::new_id;

    fn setup() -> (Db, String, String, std::path::PathBuf) {
        let db = Db::open_in_memory().unwrap();
        let temp = std::env::temp_dir().join(format!("motion-rust-library-{}", new_id()));
        std::fs::create_dir_all(&temp).unwrap();
        let project = db
            .with_conn(|conn| {
                project_service::create(
                    conn,
                    &temp,
                    CreateProjectInput {
                        name: "画布库测试".into(),
                        aspect_ratio: "16:9".into(),
                    },
                )
            })
            .unwrap();
        let root = std::path::PathBuf::from(&project.root_dir);
        let canvas_id = db
            .with_conn(|conn| list_canvases(conn, &project.id))
            .unwrap()
            .into_iter()
            .next()
            .unwrap()
            .id;
        (db, project.id, canvas_id, root)
    }

    #[test]
    fn creates_renames_isolates_and_deletes_canvases() {
        let (db, project_id, first_id, root) = setup();

        // 新建画布
        let second = db
            .with_conn(|conn| create_canvas(conn, &project_id, "第二幕"))
            .unwrap();
        assert_eq!(second.name, "第二幕");
        assert_ne!(second.id, first_id);

        // 节点写入第二个画布，不影响第一个画布
        let graph = CanvasGraph {
            nodes: vec![CanvasNode {
                id: "only-in-second".into(),
                node_type: "text".into(),
                position: crate::canvas::model::Point { x: 1.0, y: 2.0 },
                width: None,
                height: None,
                data: serde_json::json!({ "text": "第二画布" }),
            }],
            edges: vec![],
            viewport: None,
        };
        db.with_conn(|conn| save(conn, &second.id, &graph)).unwrap();
        let first = db.with_conn(|conn| load(conn, &first_id)).unwrap();
        assert!(first.nodes.is_empty());
        let listed = db
            .with_conn(|conn| list_canvases(conn, &project_id))
            .unwrap();
        let second_summary = listed.iter().find(|c| c.id == second.id).unwrap();
        assert_eq!(second_summary.node_count, 1);
        let first_summary = listed.iter().find(|c| c.id == first_id).unwrap();
        assert_eq!(first_summary.node_count, 0);

        // 重命名
        let renamed = db
            .with_conn(|conn| rename_canvas(conn, &second.id, "  重命名画布  "))
            .unwrap();
        assert_eq!(renamed.name, "重命名画布");

        // 删除画布（保留至少一个）
        db.with_conn(|conn| delete_canvas(conn, &second.id))
            .unwrap();
        let listed = db
            .with_conn(|conn| list_canvases(conn, &project_id))
            .unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, first_id);
        let error = db.with_conn(|conn| delete_canvas(conn, &first_id));
        assert!(error.is_err(), "至少保留一个画布");

        // 重命名校验
        assert!(
            db.with_conn(|conn| rename_canvas(conn, &first_id, "  "))
                .is_err()
        );

        let _ = std::fs::remove_dir_all(&root);
    }
}
