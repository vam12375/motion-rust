use std::collections::HashSet;

use rusqlite::{Connection, OptionalExtension, params};

use crate::canvas::model::{
    CanvasEdge, CanvasNode, CanvasSearchHit, CanvasSummary, CanvasViewportData, NodePoint, Point,
    Rect, Viewport, ViewportQuery,
};
use crate::error::{AppError, AppResult};
use crate::util::{new_id, now_iso};

pub const DEFAULT_NODE_WIDTH: f64 = 220.0;
pub const DEFAULT_NODE_HEIGHT: f64 = 90.0;

fn node_bounds(node: &CanvasNode) -> (f64, f64, f64, f64) {
    let width = node
        .width
        .filter(|value| value.is_finite() && *value >= 0.0)
        .unwrap_or(DEFAULT_NODE_WIDTH);
    let height = node
        .height
        .filter(|value| value.is_finite() && *value >= 0.0)
        .unwrap_or(DEFAULT_NODE_HEIGHT);
    (
        node.position.x,
        node.position.x + width,
        node.position.y,
        node.position.y + height,
    )
}

/* ------------------------------ 画布 ------------------------------ */

const CANVAS_COLUMNS: &str = "c.id, c.project_id, c.name, c.created_at, c.updated_at,
    (SELECT COUNT(*) FROM canvas_nodes n WHERE n.canvas_id = c.id),
    (SELECT COUNT(*) FROM canvas_edges e WHERE e.canvas_id = c.id)";

fn row_to_canvas(row: &rusqlite::Row<'_>) -> rusqlite::Result<CanvasSummary> {
    Ok(CanvasSummary {
        id: row.get(0)?,
        project_id: row.get(1)?,
        name: row.get(2)?,
        created_at: row.get(3)?,
        updated_at: row.get(4)?,
        node_count: row.get(5)?,
        edge_count: row.get(6)?,
    })
}

pub fn list_canvases(conn: &Connection, project_id: &str) -> AppResult<Vec<CanvasSummary>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {CANVAS_COLUMNS} FROM canvases c WHERE c.project_id = ?1 ORDER BY c.updated_at DESC, c.created_at ASC"
    ))?;
    let rows = stmt.query_map(params![project_id], row_to_canvas)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn find_canvas(conn: &Connection, id: &str) -> AppResult<Option<CanvasSummary>> {
    let canvas = conn
        .query_row(
            &format!("SELECT {CANVAS_COLUMNS} FROM canvases c WHERE c.id = ?1"),
            params![id],
            row_to_canvas,
        )
        .optional()?;
    Ok(canvas)
}

pub fn get_canvas(conn: &Connection, id: &str) -> AppResult<CanvasSummary> {
    find_canvas(conn, id)?.ok_or_else(|| AppError::NotFound(format!("画布：{id}")))
}

pub fn insert_canvas(conn: &Connection, project_id: &str, name: &str) -> AppResult<CanvasSummary> {
    let now = now_iso();
    let canvas = CanvasSummary {
        id: new_id(),
        project_id: project_id.to_string(),
        name: name.to_string(),
        created_at: now.clone(),
        updated_at: now,
        node_count: 0,
        edge_count: 0,
    };
    conn.execute(
        "INSERT INTO canvases (id, project_id, name, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            canvas.id,
            canvas.project_id,
            canvas.name,
            canvas.created_at,
            canvas.updated_at
        ],
    )?;
    Ok(canvas)
}

pub fn rename_canvas(conn: &Connection, id: &str, name: &str) -> AppResult<CanvasSummary> {
    let changed = conn.execute(
        "UPDATE canvases SET name = ?2, updated_at = ?3 WHERE id = ?1",
        params![id, name, now_iso()],
    )?;
    if changed == 0 {
        return Err(AppError::NotFound(format!("画布：{id}")));
    }
    get_canvas(conn, id)
}

pub fn touch_canvas(conn: &Connection, id: &str) -> AppResult<()> {
    conn.execute(
        "UPDATE canvases SET updated_at = ?2 WHERE id = ?1",
        params![id, now_iso()],
    )?;
    Ok(())
}

pub fn delete_canvas(conn: &Connection, id: &str) -> AppResult<bool> {
    // 节点/连线/视口通过 canvas_id 关联；外键级联只覆盖 projects，这里显式清理。
    clear(conn, id)?;
    conn.execute(
        "DELETE FROM canvas_viewports WHERE canvas_id = ?1",
        params![id],
    )?;
    let changed = conn.execute("DELETE FROM canvases WHERE id = ?1", params![id])?;
    Ok(changed > 0)
}

/* ------------------------------ 节点 / 连线 ------------------------------ */

pub fn load_nodes(conn: &Connection, canvas_id: &str) -> AppResult<Vec<CanvasNode>> {
    let mut stmt = conn.prepare(
        "SELECT id, node_type, position_x, position_y, width, height, data
         FROM canvas_nodes WHERE canvas_id = ?1 ORDER BY created_at ASC, id ASC",
    )?;
    let rows = stmt.query_map(params![canvas_id], |row| {
        let data_raw: String = row.get(6)?;
        Ok(CanvasNode {
            id: row.get(0)?,
            node_type: row.get(1)?,
            position: Point {
                x: row.get(2)?,
                y: row.get(3)?,
            },
            width: row.get(4)?,
            height: row.get(5)?,
            data: serde_json::from_str(&data_raw).unwrap_or_else(|_| serde_json::json!({})),
        })
    })?;
    let mut nodes = Vec::new();
    for row in rows {
        nodes.push(row?);
    }
    Ok(nodes)
}

fn read_edge(row: &rusqlite::Row<'_>) -> rusqlite::Result<CanvasEdge> {
    Ok(CanvasEdge {
        id: row.get(0)?,
        source: row.get(1)?,
        source_handle: row.get(2)?,
        target: row.get(3)?,
        target_handle: row.get(4)?,
        edge_type: row.get(5)?,
    })
}

pub fn selection_edges(
    conn: &Connection,
    canvas: &CanvasSummary,
    node_ids: &[String],
    include_external: bool,
    limit: usize,
) -> AppResult<Vec<CanvasEdge>> {
    // 精确查询选区。连接两端的条件都限定在本画布，独立于视口、采样和缩放。
    let operator = if include_external { "OR" } else { "AND" };
    let mut stmt = conn.prepare(&format!(
        "WITH selected(id) AS MATERIALIZED (SELECT value FROM json_each(?3))
         SELECT id, source_node_id, source_handle, target_node_id, target_handle, edge_type
         FROM canvas_edges WHERE project_id = ?1 AND canvas_id = ?2
           AND (source_node_id IN selected {operator} target_node_id IN selected)
         LIMIT ?4"
    ))?;
    let ids = serde_json::to_string(node_ids).map_err(|err| AppError::Internal(err.to_string()))?;
    let rows = stmt.query_map(params![canvas.project_id, canvas.id, ids, limit as i64], read_edge)?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn load_edges(conn: &Connection, canvas_id: &str) -> AppResult<Vec<CanvasEdge>> {
    let mut stmt = conn.prepare(
        "SELECT id, source_node_id, source_handle, target_node_id, target_handle, edge_type
         FROM canvas_edges WHERE canvas_id = ?1 ORDER BY created_at ASC, id ASC",
    )?;
    let rows = stmt.query_map(params![canvas_id], read_edge)?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn load_viewport(conn: &Connection, canvas_id: &str) -> AppResult<Option<Viewport>> {
    let viewport = conn
        .query_row(
            "SELECT x, y, zoom FROM canvas_viewports WHERE canvas_id = ?1",
            params![canvas_id],
            |row| {
                Ok(Viewport {
                    x: row.get(0)?,
                    y: row.get(1)?,
                    zoom: row.get(2)?,
                })
            },
        )
        .optional()?;
    Ok(viewport)
}

fn sync_node_rtree(conn: &Connection, rowid: i64, node: &CanvasNode) -> AppResult<()> {
    let (min_x, max_x, min_y, max_y) = node_bounds(node);
    conn.execute(
        "INSERT OR REPLACE INTO canvas_node_rtree (id, min_x, max_x, min_y, max_y)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![rowid, min_x, max_x, min_y, max_y],
    )?;
    Ok(())
}

/// 插入或更新单个节点，并同步空间索引。
pub fn upsert_node(
    conn: &Connection,
    canvas: &CanvasSummary,
    node: &CanvasNode,
) -> AppResult<()> {
    let now = now_iso();
    let data = serde_json::to_string(&node.data).unwrap_or_else(|_| "{}".into());
    let rowid: Option<i64> = conn
        .query_row(
            "INSERT INTO canvas_nodes (id, project_id, canvas_id, node_type, position_x, position_y, width, height, data, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)
             ON CONFLICT(id) DO UPDATE SET
               node_type = excluded.node_type,
               position_x = excluded.position_x,
               position_y = excluded.position_y,
               width = excluded.width,
               height = excluded.height,
               data = excluded.data,
               updated_at = excluded.updated_at
             WHERE canvas_nodes.canvas_id = excluded.canvas_id
             RETURNING rowid",
            params![
                node.id,
                canvas.project_id,
                canvas.id,
                node.node_type,
                node.position.x,
                node.position.y,
                node.width,
                node.height,
                data,
                now,
            ],
            |row| row.get(0),
        )
        .optional()?;
    let Some(rowid) = rowid else {
        return Err(AppError::Validation(format!(
            "节点 id 与其他画布冲突：{}",
            node.id
        )));
    };
    sync_node_rtree(conn, rowid, node)?;
    Ok(())
}

/// 删除节点；外键级联会清理关联连线。返回是否确实删除了记录。
pub fn delete_node(conn: &Connection, canvas_id: &str, node_id: &str) -> AppResult<bool> {
    let rowid: Option<i64> = conn
        .query_row(
            "SELECT rowid FROM canvas_nodes WHERE id = ?1 AND canvas_id = ?2",
            params![node_id, canvas_id],
            |row| row.get(0),
        )
        .optional()?;
    let Some(rowid) = rowid else {
        return Ok(false);
    };
    conn.execute(
        "DELETE FROM canvas_node_rtree WHERE id = ?1",
        params![rowid],
    )?;
    conn.execute(
        "DELETE FROM canvas_nodes WHERE id = ?1 AND canvas_id = ?2",
        params![node_id, canvas_id],
    )?;
    Ok(true)
}

pub fn upsert_edge(
    conn: &Connection,
    canvas: &CanvasSummary,
    edge: &CanvasEdge,
) -> AppResult<()> {
    let now = now_iso();
    let changed = conn.execute(
        "INSERT INTO canvas_edges (id, project_id, canvas_id, source_node_id, source_handle, target_node_id, target_handle, edge_type, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT(id) DO UPDATE SET
           source_node_id = excluded.source_node_id,
           source_handle = excluded.source_handle,
           target_node_id = excluded.target_node_id,
           target_handle = excluded.target_handle,
           edge_type = excluded.edge_type
         WHERE canvas_edges.canvas_id = excluded.canvas_id",
        params![
            edge.id,
            canvas.project_id,
            canvas.id,
            edge.source,
            edge.source_handle,
            edge.target,
            edge.target_handle,
            edge.edge_type,
            now,
        ],
    )?;
    if changed == 0 {
        return Err(AppError::Validation(format!(
            "连线 id 与其他画布冲突：{}",
            edge.id
        )));
    }
    Ok(())
}

pub fn delete_edge(conn: &Connection, canvas_id: &str, edge_id: &str) -> AppResult<bool> {
    let changed = conn.execute(
        "DELETE FROM canvas_edges WHERE id = ?1 AND canvas_id = ?2",
        params![edge_id, canvas_id],
    )?;
    Ok(changed > 0)
}

pub fn load_node_ids(conn: &Connection, canvas_id: &str) -> AppResult<HashSet<String>> {
    let mut stmt = conn.prepare("SELECT id FROM canvas_nodes WHERE canvas_id = ?1")?;
    let rows = stmt.query_map(params![canvas_id], |row| row.get::<_, String>(0))?;
    let mut out = HashSet::new();
    for row in rows {
        out.insert(row?);
    }
    Ok(out)
}

pub fn load_edge_ids(conn: &Connection, canvas_id: &str) -> AppResult<HashSet<String>> {
    let mut stmt = conn.prepare("SELECT id FROM canvas_edges WHERE canvas_id = ?1")?;
    let rows = stmt.query_map(params![canvas_id], |row| row.get::<_, String>(0))?;
    let mut out = HashSet::new();
    for row in rows {
        out.insert(row?);
    }
    Ok(out)
}

/// 兼容旧接口：整图替换节点（保留给非增量调用方/测试）。
pub fn replace_nodes(
    conn: &Connection,
    canvas: &CanvasSummary,
    nodes: &[CanvasNode],
) -> AppResult<()> {
    for node in nodes {
        upsert_node(conn, canvas, node)?;
    }
    Ok(())
}

pub fn replace_edges(
    conn: &Connection,
    canvas: &CanvasSummary,
    edges: &[CanvasEdge],
) -> AppResult<()> {
    for edge in edges {
        upsert_edge(conn, canvas, edge)?;
    }
    Ok(())
}

pub fn clear(conn: &Connection, canvas_id: &str) -> AppResult<()> {
    conn.execute(
        "DELETE FROM canvas_node_rtree WHERE id IN (SELECT rowid FROM canvas_nodes WHERE canvas_id = ?1)",
        params![canvas_id],
    )?;
    conn.execute(
        "DELETE FROM canvas_edges WHERE canvas_id = ?1",
        params![canvas_id],
    )?;
    conn.execute(
        "DELETE FROM canvas_nodes WHERE canvas_id = ?1",
        params![canvas_id],
    )?;
    Ok(())
}

pub fn save_viewport(conn: &Connection, canvas_id: &str, viewport: &Viewport) -> AppResult<()> {
    conn.execute(
        "INSERT INTO canvas_viewports (canvas_id, x, y, zoom, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(canvas_id) DO UPDATE SET x = excluded.x, y = excluded.y, zoom = excluded.zoom, updated_at = excluded.updated_at",
        params![canvas_id, viewport.x, viewport.y, viewport.zoom, now_iso()],
    )?;
    Ok(())
}

pub fn node_count(conn: &Connection, canvas_id: &str) -> AppResult<i64> {
    let count = conn.query_row(
        "SELECT COUNT(*) FROM canvas_nodes WHERE canvas_id = ?1",
        params![canvas_id],
        |row| row.get(0),
    )?;
    Ok(count)
}

pub fn edge_count(conn: &Connection, canvas_id: &str) -> AppResult<i64> {
    let count = conn.query_row(
        "SELECT COUNT(*) FROM canvas_edges WHERE canvas_id = ?1",
        params![canvas_id],
        |row| row.get(0),
    )?;
    Ok(count)
}

pub fn bounds(conn: &Connection, canvas_id: &str) -> AppResult<Option<Rect>> {
    let (min_x, min_y, max_x, max_y): (Option<f64>, Option<f64>, Option<f64>, Option<f64>) =
        conn.query_row(
            "SELECT MIN(position_x),
                    MIN(position_y),
                    MAX(position_x + COALESCE(width, ?2)),
                    MAX(position_y + COALESCE(height, ?3))
             FROM canvas_nodes WHERE canvas_id = ?1",
            params![canvas_id, DEFAULT_NODE_WIDTH, DEFAULT_NODE_HEIGHT],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )?;
    Ok(match (min_x, min_y, max_x, max_y) {
        (Some(min_x), Some(min_y), Some(max_x), Some(max_y)) => Some(Rect {
            min_x,
            min_y,
            max_x,
            max_y,
        }),
        _ => None,
    })
}

fn query_edges_in_view(
    conn: &Connection,
    canvas_id: &str,
    query: &ViewportQuery,
    limit: i64,
) -> AppResult<Vec<CanvasEdge>> {
    // 先通过 R-Tree 取视口内节点 id（限制数量，避免全景时构造超大 SQL），
    // 再用物化 CTE 驱动连线索引查询，避免全表扫描 canvas_edges。
    let id_limit = (limit).clamp(300, 1200);
    let mut stmt = conn.prepare(
        "SELECT n.id
         FROM canvas_nodes n
         WHERE n.canvas_id = ?1
           AND n.rowid IN (
             SELECT id FROM canvas_node_rtree
             WHERE max_x >= ?2 AND min_x <= ?3 AND max_y >= ?4 AND min_y <= ?5
           )
         ORDER BY n.rowid
         LIMIT ?6",
    )?;
    let rows = stmt.query_map(
        params![
            canvas_id,
            query.min_x,
            query.max_x,
            query.min_y,
            query.max_y,
            id_limit
        ],
        |row| row.get::<_, String>(0),
    )?;
    let mut visible_ids = Vec::new();
    for row in rows {
        visible_ids.push(row?);
    }
    if visible_ids.is_empty() {
        return Ok(Vec::new());
    }

    let placeholders: Vec<String> = (0..visible_ids.len())
        .map(|index| format!("(?{})", index + 2))
        .collect();
    let limit_param = visible_ids.len() + 2;
    let sql = format!(
        "WITH visible(id) AS MATERIALIZED (VALUES {})
         SELECT e.id, e.source_node_id, e.source_handle, e.target_node_id, e.target_handle, e.edge_type
         FROM canvas_edges e
         JOIN visible sv ON sv.id = e.source_node_id
         JOIN visible tv ON tv.id = e.target_node_id
         WHERE e.canvas_id = ?1
         ORDER BY e.id
         LIMIT ?{limit_param}",
        placeholders.join(", ")
    );
    let mut edge_stmt = conn.prepare(&sql)?;
    let mut values: Vec<rusqlite::types::Value> = Vec::with_capacity(visible_ids.len() + 2);
    values.push(canvas_id.to_string().into());
    for id in visible_ids {
        values.push(id.into());
    }
    values.push(limit.into());
    let rows = edge_stmt.query_map(rusqlite::params_from_iter(values.iter()), read_edge)?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// 均匀采样节点摘要（概览/迷你地图），最多 `max_points` 个。
pub fn overview(conn: &Connection, canvas_id: &str, max_points: i64) -> AppResult<Vec<NodePoint>> {
    let total = node_count(conn, canvas_id)?;
    if total == 0 || max_points <= 0 {
        return Ok(Vec::new());
    }
    let stride = (total / max_points).max(1);
    let mut stmt = conn.prepare(
        "SELECT id, node_type, position_x, position_y,
                COALESCE(width, ?4), COALESCE(height, ?5)
         FROM canvas_nodes
         WHERE canvas_id = ?1 AND (rowid % ?2) = 0
         ORDER BY rowid
         LIMIT ?3",
    )?;
    let rows = stmt.query_map(
        params![
            canvas_id,
            stride,
            max_points,
            DEFAULT_NODE_WIDTH,
            DEFAULT_NODE_HEIGHT
        ],
        |row| {
            Ok(NodePoint {
                id: row.get(0)?,
                node_type: row.get(1)?,
                x: row.get(2)?,
                y: row.get(3)?,
                width: row.get(4)?,
                height: row.get(5)?,
            })
        },
    )?;
    let mut points = Vec::new();
    for row in rows {
        points.push(row?);
    }
    Ok(points)
}

pub fn query_viewport(
    conn: &Connection,
    canvas_id: &str,
    query: &ViewportQuery,
) -> AppResult<CanvasViewportData> {
    let max_nodes = query.max_nodes.unwrap_or(2000).clamp(1, 10_000) as i64;
    let max_edges = query.max_edges.unwrap_or(4000).clamp(1, 50_000) as i64;
    let include_edges = query.include_edges.unwrap_or(true);
    let include_counts = query.include_counts.unwrap_or(false);
    let include_overview = query.include_overview.unwrap_or(false);

    let (total_nodes, total_edges) = if include_counts {
        (
            node_count(conn, canvas_id)?,
            edge_count(conn, canvas_id)?,
        )
    } else {
        (0, 0)
    };
    // 边界计算需要全表扫描，仅在 canvas_meta 中按需提供，避免拖慢每次平移查询。

    let in_view_nodes: i64 = conn.query_row(
        "SELECT COUNT(*)
         FROM canvas_nodes n
         WHERE n.canvas_id = ?1
           AND n.rowid IN (
             SELECT id FROM canvas_node_rtree
             WHERE max_x >= ?2 AND min_x <= ?3 AND max_y >= ?4 AND min_y <= ?5
           )",
        params![
            canvas_id,
            query.min_x,
            query.max_x,
            query.min_y,
            query.max_y
        ],
        |row| row.get(0),
    )?;

    let mut stmt = conn.prepare(
        "SELECT n.id, n.node_type, n.position_x, n.position_y, n.width, n.height, n.data
         FROM canvas_nodes n
         WHERE n.canvas_id = ?1
           AND n.rowid IN (
             SELECT id FROM canvas_node_rtree
             WHERE max_x >= ?2 AND min_x <= ?3 AND max_y >= ?4 AND min_y <= ?5
           )
         ORDER BY n.id
         LIMIT ?6",
    )?;
    let rows = stmt.query_map(
        params![
            canvas_id,
            query.min_x,
            query.max_x,
            query.min_y,
            query.max_y,
            max_nodes
        ],
        |row| {
            let data_raw: String = row.get(6)?;
            Ok(CanvasNode {
                id: row.get(0)?,
                node_type: row.get(1)?,
                position: Point {
                    x: row.get(2)?,
                    y: row.get(3)?,
                },
                width: row.get(4)?,
                height: row.get(5)?,
                data: serde_json::from_str(&data_raw).unwrap_or_else(|_| serde_json::json!({})),
            })
        },
    )?;
    let mut nodes = Vec::new();
    for row in rows {
        nodes.push(row?);
    }
    let truncated = in_view_nodes > nodes.len() as i64;

    let edges = if include_edges {
        query_edges_in_view(conn, canvas_id, query, max_edges)?
    } else {
        Vec::new()
    };

    let overview = if include_overview {
        overview(conn, canvas_id, 1500)?
    } else {
        Vec::new()
    };

    Ok(CanvasViewportData {
        nodes,
        edges,
        total_nodes,
        total_edges,
        in_view_nodes,
        truncated,
        bounds: None,
        overview,
    })
}

fn search_summary(node_type: &str, id: &str, data: &serde_json::Value) -> String {
    for key in ["text", "prompt", "name", "label", "title", "description"] {
        if let Some(text) = data.get(key).and_then(serde_json::Value::as_str) {
            let trimmed = text.trim();
            if !trimmed.is_empty() {
                return trimmed.chars().take(80).collect();
            }
        }
    }
    format!("{node_type} · {id}")
}

/// 全画布搜索（id + JSON 数据），限制返回数量，供前端搜索定位使用。
pub fn search(
    conn: &Connection,
    canvas_id: &str,
    query: &str,
    limit: i64,
) -> AppResult<Vec<CanvasSearchHit>> {
    let pattern = format!(
        "%{}%",
        query
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_")
    );
    let mut stmt = conn.prepare(
        "SELECT id, node_type, position_x, position_y,
                COALESCE(width, ?4), COALESCE(height, ?5), data
         FROM canvas_nodes
         WHERE canvas_id = ?1
           AND (id LIKE ?2 ESCAPE '\\' OR data LIKE ?2 ESCAPE '\\')
         ORDER BY id
         LIMIT ?3",
    )?;
    let rows = stmt.query_map(
        params![
            canvas_id,
            pattern,
            limit,
            DEFAULT_NODE_WIDTH,
            DEFAULT_NODE_HEIGHT
        ],
        |row| {
            let id: String = row.get(0)?;
            let node_type: String = row.get(1)?;
            let data_raw: String = row.get(6)?;
            let data: serde_json::Value =
                serde_json::from_str(&data_raw).unwrap_or_else(|_| serde_json::json!({}));
            let summary = search_summary(&node_type, &id, &data);
            Ok(CanvasSearchHit {
                id,
                node_type,
                x: row.get(2)?,
                y: row.get(3)?,
                width: row.get(4)?,
                height: row.get(5)?,
                summary,
            })
        },
    )?;
    let mut hits = Vec::new();
    for row in rows {
        hits.push(row?);
    }
    Ok(hits)
}

/// 生成任务完成后把输出素材回填到来源画布节点的 data（assetId / name）。
pub fn attach_asset(
    conn: &Connection,
    project_id: &str,
    node_id: &str,
    asset_id: &str,
    asset_name: &str,
) -> AppResult<bool> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT data FROM canvas_nodes WHERE id = ?1 AND project_id = ?2",
            params![node_id, project_id],
            |row| row.get(0),
        )
        .optional()?;
    let Some(raw) = raw else {
        return Ok(false);
    };
    let mut data: serde_json::Value =
        serde_json::from_str(&raw).unwrap_or_else(|_| serde_json::json!({}));
    if !data.is_object() {
        data = serde_json::json!({});
    }
    let now = now_iso();
    data["assetId"] = serde_json::Value::String(asset_id.to_string());
    data["name"] = serde_json::Value::String(asset_name.to_string());
    let mut history: Vec<serde_json::Value> = data
        .get("history")
        .and_then(serde_json::Value::as_array)
        .cloned()
        .unwrap_or_default();
    history.push(serde_json::json!({
        "assetId": asset_id,
        "name": asset_name,
        "createdAt": now,
    }));
    if history.len() > 8 {
        let overflow = history.len() - 8;
        history.drain(0..overflow);
    }
    data["history"] = serde_json::Value::Array(history);
    let serialized = serde_json::to_string(&data).unwrap_or_else(|_| "{}".into());
    let changed = conn.execute(
        "UPDATE canvas_nodes SET data = ?3, updated_at = ?4 WHERE id = ?1 AND project_id = ?2",
        params![node_id, project_id, serialized, now],
    )?;
    Ok(changed > 0)
}
