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
        match status.as_str() {
            "queued" => counts.queued += count,
            "submitting" | "running" | "downloading" | "cancel_requested" => {
                counts.active += count
            }
            "succeeded" => counts.succeeded += count,
            "failed" | "unknown" => counts.failed += count,
            "canceled" => counts.canceled += count,
            _ => {}
        }
    }
    Ok(counts)
}

pub fn list_batch_jobs(conn: &Connection, batch_id: &str) -> AppResult<Vec<Job>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {} FROM generation_jobs WHERE batch_id = ?1 ORDER BY created_at ASC, id ASC",
        "id, project_id, batch_id, shot_id, provider_id, model, prompt, negative_prompt, params, status, progress, remote_task_id, output_path, output_asset_id, error_type, error_message, attempt_count, created_at, updated_at, started_at, finished_at, canvas_node_id"
    ))?;
    let rows = stmt.query_map(params![batch_id], |row| {
        let params_raw: String = row.get(8)?;
        Ok(Job {
            id: row.get(0)?,
            project_id: row.get(1)?,
            batch_id: row.get(2)?,
            shot_id: row.get(3)?,
            provider_id: row.get(4)?,
            model: row.get(5)?,
            prompt: row.get(6)?,
            negative_prompt: row.get(7)?,
            params: serde_json::from_str(&params_raw).unwrap_or_else(|_| serde_json::json!({})),
            status: row.get(9)?,
            progress: row.get(10)?,
            remote_task_id: row.get(11)?,
            output_path: row.get(12)?,
            output_asset_id: row.get(13)?,
            error_type: row.get(14)?,
            error_message: row.get(15)?,
            attempt_count: row.get(16)?,
            created_at: row.get(17)?,
            updated_at: row.get(18)?,
            started_at: row.get(19)?,
            finished_at: row.get(20)?,
            canvas_node_id: row.get(21)?,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn batch_job_ids(conn: &Connection, batch_id: &str) -> AppResult<Vec<String>> {
    let mut stmt =
        conn.prepare("SELECT id FROM generation_jobs WHERE batch_id = ?1 ORDER BY created_at ASC")?;
    let rows = stmt.query_map(params![batch_id], |row| row.get::<_, String>(0))?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn cancel_batch(conn: &Connection, batch_id: &str) -> AppResult<()> {
    let ids = batch_job_ids(conn, batch_id)?;
    for id in ids {
        queue_repo::request_cancel(conn, &id)?;
    }
    conn.execute(
        "UPDATE generation_batches SET status = 'canceled', updated_at = ?2 WHERE id = ?1 AND status != 'done'",
        params![batch_id, now_iso()],
    )?;
    Ok(())
}

pub fn retry_failed_in_batch(conn: &Connection, batch_id: &str) -> AppResult<usize> {
    let jobs = list_batch_jobs(conn, batch_id)?;
    let mut retried = 0usize;
    for job in jobs {
        if matches!(job.status.as_str(), "failed" | "canceled" | "unknown") {
            queue_repo::reset_for_retry(conn, &job.id)?;
            if let Some(shot_id) = job.shot_id.clone() {
                queue_repo::update_shot_status(conn, &shot_id, "queued", None)?;
            }
            retried += 1;
        }
    }
    Ok(retried)
}

pub fn delete_batch(conn: &Connection, batch_id: &str) -> AppResult<()> {
    let ids = batch_job_ids(conn, batch_id)?;
    for id in ids {
        conn.execute("DELETE FROM generation_jobs WHERE id = ?1", params![id])?;
    }
    let changed = conn.execute(
        "DELETE FROM generation_batches WHERE id = ?1",
        params![batch_id],
    )?;
    if changed == 0 {
        return Err(AppError::NotFound(format!("批次 {batch_id}")));
    }
    Ok(())
}
