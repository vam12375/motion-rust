use rusqlite::{Connection, OptionalExtension, params};

use crate::batch::model::{Batch, BatchCounts};
use crate::error::{AppError, AppResult};
use crate::queue::model::Job;
use crate::queue::repository as queue_repo;
use crate::util::now_iso;

const BATCH_COLUMNS: &str = "id, project_id, name, provider_id, model, params, total_jobs, max_jobs, cost_limit, estimated_cost, status, created_at, updated_at";

fn row_to_batch(row: &rusqlite::Row<'_>) -> rusqlite::Result<Batch> {
    let params_raw: String = row.get(5)?;
    Ok(Batch {
        id: row.get(0)?,
        project_id: row.get(1)?,
        name: row.get(2)?,
        provider_id: row.get(3)?,
        model: row.get(4)?,
        params: serde_json::from_str(&params_raw).unwrap_or_else(|_| serde_json::json!({})),
        total_jobs: row.get(6)?,
        max_jobs: row.get(7)?,
        cost_limit: row.get(8)?,
        estimated_cost: row.get(9)?,
        status: row.get(10)?,
        created_at: row.get(11)?,
        updated_at: row.get(12)?,
    })
}

pub fn insert_batch(conn: &Connection, batch: &Batch) -> AppResult<()> {
    conn.execute(
        "INSERT INTO generation_batches (id, project_id, name, provider_id, model, params, total_jobs, max_jobs, cost_limit, estimated_cost, status, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
        params![
            batch.id,
            batch.project_id,
            batch.name,
            batch.provider_id,
            batch.model,
            serde_json::to_string(&batch.params).unwrap_or_else(|_| "{}".into()),
            batch.total_jobs,
            batch.max_jobs,
            batch.cost_limit,
            batch.estimated_cost,
            batch.status,
            batch.created_at,
            batch.updated_at,
        ],
    )?;
    Ok(())
}

pub fn get_batch(conn: &Connection, id: &str) -> AppResult<Batch> {
    let sql = format!("SELECT {BATCH_COLUMNS} FROM generation_batches WHERE id = ?1");
    conn.query_row(&sql, params![id], row_to_batch)
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("批次 {id}")))
}

pub fn list_batches(conn: &Connection, project_id: &str) -> AppResult<Vec<Batch>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {BATCH_COLUMNS} FROM generation_batches WHERE project_id = ?1 ORDER BY created_at DESC, id DESC"
    ))?;
    let rows = stmt.query_map(params![project_id], row_to_batch)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn counts_for_batch(conn: &Connection, batch_id: &str) -> AppResult<BatchCounts> {
    let mut stmt = conn.prepare(
        "SELECT status, COUNT(*) FROM generation_jobs WHERE batch_id = ?1 GROUP BY status",
    )?;
    let rows = stmt.query_map(params![batch_id], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
    })?;

    let mut counts = BatchCounts::default();
    for row in rows {
        let (status, count) = row?;
        if queue_repo::can_retry(&status) {
            counts.retryable += count;
        }
        match status.as_str() {
            "queued" => counts.queued += count,
            "submitting" | "running" | "downloading" | "cancel_requested" => counts.active += count,
            "succeeded" => counts.succeeded += count,
            "failed" => counts.failed += count,
            "unknown" => counts.unknown += count,
            "canceled" => counts.canceled += count,
            _ => {}
        }
    }
    Ok(counts)
}

pub fn list_batch_jobs(conn: &Connection, batch_id: &str) -> AppResult<Vec<Job>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {} FROM generation_jobs WHERE batch_id = ?1 ORDER BY created_at ASC, id ASC",
        queue_repo::JOB_COLUMNS
    ))?;
    let rows = stmt.query_map([batch_id], queue_repo::row_to_job)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn batch_job_ids(conn: &Connection, batch_id: &str) -> AppResult<Vec<String>> {
    matching_job_ids(conn, batch_id, |_| true)
}

fn matching_job_ids(
    conn: &Connection,
    batch_id: &str,
    include: impl Fn(&str) -> bool,
) -> AppResult<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT id, status FROM generation_jobs WHERE batch_id = ?1 ORDER BY created_at, id",
    )?;
    let mut rows = stmt.query([batch_id])?;
    let mut ids = Vec::new();
    while let Some(row) = rows.next()? {
        if include(&row.get::<_, String>(1)?) {
            ids.push(row.get(0)?);
        }
    }
    Ok(ids)
}

fn refresh_batch(conn: &Connection, batch_id: &str) -> AppResult<()> {
    let counts = counts_for_batch(conn, batch_id)?;
    conn.execute(
        "UPDATE generation_batches SET status = ?2, updated_at = ?3 WHERE id = ?1",
        params![batch_id, counts.derived_status(), now_iso()],
    )?;
    Ok(())
}

pub fn cancel_batch(conn: &Connection, batch_id: &str) -> AppResult<()> {
    let ids = matching_job_ids(conn, batch_id, |status| {
        matches!(status, "queued" | "submitting" | "running" | "downloading")
    })?;
    for id in ids {
        queue_repo::request_cancel(conn, &id)?;
    }
    refresh_batch(conn, batch_id)
}

pub fn retry_failed_in_batch(conn: &Connection, batch_id: &str) -> AppResult<usize> {
    let ids = matching_job_ids(conn, batch_id, queue_repo::can_retry)?;
    for id in &ids {
        queue_repo::reset_for_retry(conn, id)?;
    }
    refresh_batch(conn, batch_id)?;
    Ok(ids.len())
}

pub fn delete_batch(conn: &Connection, batch_id: &str) -> AppResult<()> {
    let tx = conn.unchecked_transaction()?;
    let protected: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM generation_jobs WHERE batch_id = ?1
         AND status NOT IN ('succeeded','failed','canceled'))",
        [batch_id],
        |row| row.get(0),
    )?;
    if protected {
        return Err(AppError::Validation("请先处理进行中和待确认的任务".into()));
    }
    // 重新生成的来源记录及尝试历史需要保留，删除批次时外键会将其 batch_id 置空。
    tx.execute(
        "DELETE FROM generation_jobs WHERE batch_id = ?1 AND NOT EXISTS (
            SELECT 1 FROM generation_jobs AS child WHERE child.source_job_id = generation_jobs.id
         )",
        [batch_id],
    )?;
    let changed = tx.execute("DELETE FROM generation_batches WHERE id = ?1", [batch_id])?;
    if changed == 0 {
        return Err(AppError::NotFound(format!("批次 {batch_id}")));
    }
    tx.commit()?;
    Ok(())
}
