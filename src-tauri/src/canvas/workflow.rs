use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;

use super::model::{CanvasGraph, CanvasNode, Point};
use super::{repository, service};
use crate::error::{AppError, AppResult};
use crate::util::now_iso;

/// 大画布只提取所选终点的依赖闭包。UNION 去重，环路由执行器在调用模型之前报告。
pub fn inputs(conn: &Connection, canvas_id: &str, node_ids: &[String]) -> AppResult<CanvasGraph> {
    let canvas = repository::get_canvas(conn, canvas_id)?;
    let selected =
        serde_json::to_string(node_ids).map_err(|e| AppError::Internal(e.to_string()))?;
    let mut stmt = conn.prepare(
        "WITH RECURSIVE selected(id) AS MATERIALIZED (SELECT value FROM json_each(?2)),
         inputs(id) AS (
             SELECT id FROM selected
             UNION
             SELECT id FROM canvas_nodes WHERE canvas_id=?1
               AND EXISTS(SELECT 1 FROM canvas_nodes WHERE id IN selected AND canvas_id=?1 AND node_type='group')
               AND json_extract(data, '$.parentId') IN selected
             UNION
             SELECT e.source_node_id FROM inputs i JOIN canvas_edges e ON e.target_node_id = i.id
             WHERE e.canvas_id = ?1 AND e.project_id=?3 LIMIT 2001
         ), included(id) AS (
             SELECT id FROM inputs
             UNION
             SELECT o.id FROM inputs i JOIN canvas_edges e ON e.source_node_id=i.id
               JOIN canvas_nodes o ON o.id=e.target_node_id AND o.node_type IN ('image','video')
             WHERE e.canvas_id=?1 AND e.project_id=?3 AND o.canvas_id=?1 LIMIT 2001
         ) SELECT n.id, n.node_type, n.position_x, n.position_y, n.width, n.height, n.data
           FROM included i JOIN canvas_nodes n ON n.id = i.id WHERE n.canvas_id = ?1",
    )?;
    let nodes = stmt
        .query_map(params![canvas_id, selected, canvas.project_id], |row| {
            Ok(CanvasNode {
                id: row.get(0)?,
                node_type: row.get(1)?,
                position: Point {
                    x: row.get(2)?,
                    y: row.get(3)?,
                },
                width: row.get(4)?,
                height: row.get(5)?,
                data: serde_json::from_str(&row.get::<_, String>(6)?).unwrap_or_default(),
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    if nodes.len() > 2000 {
        return Err(AppError::Validation(
            "上游超过 2000 个节点，请缩小运行范围".into(),
        ));
    }
    let ids: Vec<_> = nodes.iter().map(|node| node.id.clone()).collect();
    let edges = service::selection_edges(conn, canvas_id, &ids, false)?;
    Ok(CanvasGraph {
        nodes,
        edges,
        viewport: None,
    })
}

/// 仅合并生成结果。即使用户已离开画布，也不会用运行开始时的快照覆盖后续编辑或恢复已删节点。
pub fn write_output(
    conn: &Connection,
    canvas_id: &str,
    node_id: &str,
    output: Value,
) -> AppResult<()> {
    let canvas = repository::get_canvas(conn, canvas_id)?;
    let kind: String = conn
        .query_row(
            "SELECT node_type FROM canvas_nodes WHERE canvas_id = ?1 AND id = ?2",
            params![canvas_id, node_id],
            |row| row.get(0),
        )
        .optional()?
        .ok_or_else(|| AppError::Validation("回填目标已删除".into()))?;
    let mut fields = serde_json::json!({});
    if kind == "textGen" && output["result"].is_string() {
        fields["result"] = output["result"].clone();
        fields["latencyMs"] = output["latencyMs"].clone();
    } else if let Some(id) = output["assetId"].as_str() {
        let asset = crate::assets::repository::get(conn, id)?;
        if asset.project_id != canvas.project_id || kind.trim_end_matches("Gen") != asset.kind {
            return Err(AppError::Validation("回填素材与节点不匹配".into()));
        }
        fields["assetId"] = Value::from(id);
        fields["name"] = Value::from(asset.name);
    } else {
        return Err(AppError::Validation("生成结果无效".into()));
    }
    if let Some(history) = output["history"].as_array() {
        fields["history"] = Value::from(history[history.len().saturating_sub(8)..].to_vec());
    }
    conn.execute(
        "UPDATE canvas_nodes SET data=json_patch(data,?3), updated_at=?4 WHERE canvas_id=?1 AND id=?2",
        params![canvas_id, node_id, fields.to_string(), now_iso()],
    )?;
    repository::touch_canvas(conn, canvas_id)
}
