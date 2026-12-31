use std::collections::HashMap;

use rusqlite::{Connection, OptionalExtension, params};

use crate::error::{AppError, AppResult};
use crate::queue::model::{Job, JobAttempt, NewJob};
use crate::util::{new_id, now_iso};

const JOB_COLUMNS: &str = "id, project_id, batch_id, shot_id, provider_id, model, prompt, negative_prompt, params, status, progress, remote_task_id, output_path, output_asset_id, error_type, error_message, attempt_count, created_at, updated_at, started_at, finished_at, canvas_node_id";

fn row_to_job(row: &rusqlite::Row<'_>) -> rusqlite::Result<Job> {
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
}

fn row_to_attempt(row: &rusqlite::Row<'_>) -> rusqlite::Result<JobAttempt> {
    Ok(JobAttempt {
        id: row.get(0)?,
        job_id: row.get(1)?,
        attempt_no: row.get(2)?,
        started_at: row.get(3)?,
        finished_at: row.get(4)?,
        status: row.get(5)?,
        provider_job_id: row.get(6)?,
        error_type: row.get(7)?,
        error_message: row.get(8)?,
        response_summary: row.get(9)?,
        output_path: row.get(10)?,
    })
}

pub fn list_jobs(conn: &Connection, project_id: &str) -> AppResult<Vec<Job>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {JOB_COLUMNS} FROM generation_jobs WHERE project_id = ?1 ORDER BY created_at DESC, id DESC"
    ))?;
    let rows = stmt.query_map(params![project_id], row_to_job)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn get_job(conn: &Connection, id: &str) -> AppResult<Job> {
    let sql = format!("SELECT {JOB_COLUMNS} FROM generation_jobs WHERE id = ?1");
    conn.query_row(&sql, params![id], row_to_job)
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("任务 {id}")))
}

pub fn list_attempts(conn: &Connection, job_id: &str) -> AppResult<Vec<JobAttempt>> {
    let mut stmt = conn.prepare(
        "SELECT id, job_id, attempt_no, started_at, finished_at, status, provider_job_id, error_type, error_message, response_summary, output_path
         FROM job_attempts WHERE job_id = ?1 ORDER BY attempt_no ASC",
    )?;
    let rows = stmt.query_map(params![job_id], row_to_attempt)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn insert_job(conn: &Connection, job: &NewJob) -> AppResult<Job> {
    let now = now_iso();
    let mut params = job.params.clone();
    crate::providers::catalog::snapshot_video(&job.provider_id, &mut params)?;
    conn.execute(
        "INSERT INTO generation_jobs (id, project_id, batch_id, shot_id, canvas_node_id, provider_id, model, prompt, negative_prompt, params, status, progress, attempt_count, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'queued', 0, 0, ?11, ?11)",
        params![
            job.id,
            job.project_id,
            job.batch_id,
            job.shot_id,
            job.canvas_node_id,
            job.provider_id,
            job.model,
            job.prompt,
            job.negative_prompt,
            serde_json::to_string(&params).unwrap_or_else(|_| "{}".into()),
            now,
        ],
    )?;
    get_job(conn, &job.id)
}

/// 将任务置为提交中，并返回新的 attempt 编号。
pub fn mark_submitting(conn: &Connection, job_id: &str) -> AppResult<i64> {
    let now = now_iso();
    let attempt_no: i64 = conn.query_row(
        "SELECT COALESCE(MAX(attempt_no), 0) + 1 FROM job_attempts WHERE job_id = ?1",
        params![job_id],
        |row| row.get(0),
    )?;
    let changed = conn.execute(
        "UPDATE generation_jobs SET status = 'submitting', progress = 0, error_type = NULL, error_message = NULL, next_poll_at = NULL, updated_at = ?2 WHERE id = ?1 AND status = 'queued'",
        params![job_id, now],
    )?;
    if changed == 0 {
        return Ok(0);
    }
    conn.execute(
        "INSERT INTO job_attempts (id, job_id, attempt_no, started_at, status) VALUES (?1, ?2, ?3, ?4, 'running')",
        params![new_id(), job_id, attempt_no, now],
    )?;
    conn.execute(
        "UPDATE generation_jobs SET attempt_count = ?2 WHERE id = ?1",
        params![job_id, attempt_no],
    )?;
    Ok(attempt_no)
}

/// 提交成功进入运行态。仅当任务仍处于 submitting 时生效，避免覆盖并发取消。
pub fn mark_running(conn: &Connection, job_id: &str, remote_task_id: &str) -> AppResult<bool> {
    let now = now_iso();
    let changed = conn.execute(
        "UPDATE generation_jobs SET status = 'running', remote_task_id = ?2, started_at = ?3, updated_at = ?3, failures = 0, next_poll_at = NULL WHERE id = ?1 AND status = 'submitting'",
        params![job_id, remote_task_id, now],
    )?;
    if changed == 0 {
        return Ok(false);
    }
    conn.execute(
        "UPDATE job_attempts SET provider_job_id = ?2 WHERE job_id = ?1 AND attempt_no = (SELECT MAX(attempt_no) FROM job_attempts WHERE job_id = ?1)",
        params![job_id, remote_task_id],
    )?;
    Ok(true)
}

pub fn update_progress(conn: &Connection, job_id: &str, progress: f64) -> AppResult<()> {
    conn.execute(
        "UPDATE generation_jobs SET progress = ?2, updated_at = ?3 WHERE id = ?1",
        params![job_id, progress.clamp(0.0, 1.0), now_iso()],
    )?;
    Ok(())
}

pub fn mark_downloading(conn: &Connection, job_id: &str) -> AppResult<bool> {
    let changed = conn.execute(
        "UPDATE generation_jobs SET status = 'downloading', progress = 0.98, next_poll_at = NULL, updated_at = ?2 WHERE id = ?1 AND status = 'running'",
        params![job_id, now_iso()],
    )?;
    Ok(changed > 0)
}

pub fn mark_succeeded(
    conn: &Connection,
    job_id: &str,
    output_path: &str,
    output_asset_id: &str,
) -> AppResult<bool> {
    let now = now_iso();
    let changed = conn.execute(
        "UPDATE generation_jobs SET status = 'succeeded', progress = 1, output_path = ?2, output_asset_id = ?3, error_type = NULL, error_message = NULL, next_poll_at = NULL, finished_at = ?4, updated_at = ?4 WHERE id = ?1 AND status = 'downloading'",
        params![job_id, output_path, output_asset_id, now],
    )?;
    if changed == 0 {
        return Ok(false);
    }
    finish_latest_attempt(conn, job_id, "succeeded", None, None, Some(output_path))?;
    Ok(true)
}

pub fn mark_failed(
    conn: &Connection,
    job_id: &str,
    error_type: &str,
    error_message: &str,
) -> AppResult<bool> {
    let now = now_iso();
    let changed = conn.execute(
        "UPDATE generation_jobs SET status = 'failed', error_type = ?2, error_message = ?3, next_poll_at = NULL, finished_at = ?4, updated_at = ?4 WHERE id = ?1 AND status NOT IN ('canceled', 'succeeded')",
        params![job_id, error_type, error_message, now],
    )?;
    if changed == 0 {
        return Ok(false);
    }
    finish_latest_attempt(
        conn,
        job_id,
        "failed",
        Some(error_type),
        Some(error_message),
        None,
    )?;
    Ok(true)
}

pub fn mark_canceled(conn: &Connection, job_id: &str) -> AppResult<()> {
    let now = now_iso();
    conn.execute(
        "UPDATE generation_jobs SET status = 'canceled', next_poll_at = NULL, finished_at = ?2, updated_at = ?2 WHERE id = ?1",
        params![job_id, now],
    )?;
    finish_latest_attempt(conn, job_id, "canceled", None, None, None)?;
    Ok(())
}

pub fn mark_unknown(conn: &Connection, job_id: &str, message: &str) -> AppResult<()> {
    conn.execute(
        "UPDATE generation_jobs SET status = 'unknown', error_type = 'provider_unknown', error_message = ?2, updated_at = ?3 WHERE id = ?1",
        params![job_id, message, now_iso()],
    )?;
    Ok(())
}

fn finish_latest_attempt(
    conn: &Connection,
    job_id: &str,
    status: &str,
    error_type: Option<&str>,
    error_message: Option<&str>,
    output_path: Option<&str>,
) -> AppResult<()> {
    conn.execute(
        "UPDATE job_attempts SET status = ?2, finished_at = ?3, error_type = ?4, error_message = ?5, output_path = COALESCE(?6, output_path)
         WHERE job_id = ?1 AND attempt_no = (SELECT MAX(attempt_no) FROM job_attempts WHERE job_id = ?1)",
        params![job_id, status, now_iso(), error_type, error_message, output_path],
    )?;
    Ok(())
}

/// 请求取消：排队中的直接取消，运行中的标记为 cancel_requested 交给调度器处理。
pub fn request_cancel(conn: &Connection, job_id: &str) -> AppResult<Job> {
    let job = get_job(conn, job_id)?;
    match job.status.as_str() {
        "queued" | "submitting" | "unknown" => {
            mark_canceled(conn, job_id)?;
        }
        "running" | "downloading" => {
            conn.execute(
                "UPDATE generation_jobs SET status = 'cancel_requested', updated_at = ?2 WHERE id = ?1",
                params![job_id, now_iso()],
            )?;
        }
        _ => {}
    }
    get_job(conn, job_id)
}

/// 重置失败/取消/未知任务为排队状态，保留历史 attempt。
pub fn reset_for_retry(conn: &Connection, job_id: &str) -> AppResult<Job> {
    let job = get_job(conn, job_id)?;
    if !matches!(job.status.as_str(), "failed" | "canceled" | "unknown") {
        return Err(AppError::Validation(format!(
            "当前状态（{}）不允许重试",
            job.status
        )));
    }
    conn.execute(
        "UPDATE generation_jobs SET status = 'queued', progress = 0, remote_task_id = NULL, error_type = NULL, error_message = NULL, started_at = NULL, finished_at = NULL, failures = 0, next_poll_at = NULL, updated_at = ?2 WHERE id = ?1",
        params![job_id, now_iso()],
    )?;
    get_job(conn, job_id)
}

/// 活动任务数量按服务商统计。
pub fn active_counts(conn: &Connection) -> AppResult<HashMap<String, i64>> {
    let mut stmt = conn.prepare(
        "SELECT provider_id, COUNT(*) FROM generation_jobs WHERE status IN ('submitting','running','downloading','cancel_requested') GROUP BY provider_id",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
    })?;
    let mut map = HashMap::new();
    for row in rows {
        let (provider, count) = row?;
        map.insert(provider, count);
    }
    Ok(map)
}

/// 每家供应商各取一页，避免长队列阻塞其他尚有空闲并发额度的供应商。
pub fn queued_jobs(conn: &Connection, per_provider: i64) -> AppResult<Vec<Job>> {
    let now = now_iso();
    let mut stmt = conn.prepare(&format!(
        "WITH pending AS (
           SELECT id, ROW_NUMBER() OVER (PARTITION BY provider_id ORDER BY created_at, id) AS position
           FROM generation_jobs WHERE status = 'queued' AND (next_poll_at IS NULL OR next_poll_at <= ?2)
         ) SELECT {JOB_COLUMNS} FROM generation_jobs WHERE id IN (SELECT id FROM pending WHERE position <= ?1)
           ORDER BY created_at, id"
    ))?;
    let rows = stmt.query_map(params![per_provider, now], row_to_job)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn active_jobs(conn: &Connection) -> AppResult<Vec<Job>> {
    let now = now_iso();
    let mut stmt = conn.prepare(&format!(
        "SELECT {JOB_COLUMNS} FROM generation_jobs WHERE status IN ('running','downloading','cancel_requested') AND (status != 'running' OR next_poll_at IS NULL OR next_poll_at <= ?1) ORDER BY created_at ASC, id ASC"
    ))?;
    let rows = stmt.query_map(params![now], row_to_job)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn count_by_status(conn: &Connection, project_id: &str) -> AppResult<HashMap<String, i64>> {
    let mut stmt = conn.prepare(
        "SELECT status, COUNT(*) FROM generation_jobs WHERE project_id = ?1 GROUP BY status",
    )?;
    let rows = stmt.query_map(params![project_id], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
    })?;
    let mut map = HashMap::new();
    for row in rows {
        let (status, count) = row?;
        map.insert(status, count);
    }
    Ok(map)
}

pub fn update_shot_status(
    conn: &Connection,
    shot_id: &str,
    status: &str,
    output_asset_id: Option<&str>,
) -> AppResult<()> {
    conn.execute(
        "UPDATE shots SET status = ?2, output_asset_id = COALESCE(?3, output_asset_id), updated_at = ?4 WHERE id = ?1",
        params![shot_id, status, output_asset_id, now_iso()],
    )?;
    Ok(())
}

/// 下载阶段发生可重试错误：回到 running，并按退避时间安排下一次轮询/下载。
pub fn mark_running_after_download_failure(
    conn: &Connection,
    job_id: &str,
    next_poll_at: &str,
) -> AppResult<()> {
    conn.execute(
        "UPDATE generation_jobs SET status = 'running', progress = 0.9, next_poll_at = ?2, updated_at = ?3 WHERE id = ?1 AND status = 'downloading'",
        params![job_id, next_poll_at, now_iso()],
    )?;
    Ok(())
}

/// 记录一次非致命失败（可重试的网络/限流错误）。
pub fn increment_failures(conn: &Connection, job_id: &str) -> AppResult<i64> {
    let failures: i64 = conn.query_row(
        "UPDATE generation_jobs SET failures = failures + 1, updated_at = ?2 WHERE id = ?1 RETURNING failures",
        params![job_id, now_iso()],
        |row| row.get(0),
    )?;
    Ok(failures)
}

/// 安排下一次轮询时间（不改变连续失败次数）。
pub fn schedule_poll(conn: &Connection, job_id: &str, next_poll_at: &str) -> AppResult<()> {
    conn.execute(
        "UPDATE generation_jobs SET next_poll_at = ?2, updated_at = ?3 WHERE id = ?1",
        params![job_id, next_poll_at, now_iso()],
    )?;
    Ok(())
}

/// 轮询成功/恢复正常：清零连续失败次数并安排下一次轮询时间。
pub fn schedule_poll_ok(conn: &Connection, job_id: &str, next_poll_at: &str) -> AppResult<()> {
    conn.execute(
        "UPDATE generation_jobs SET failures = 0, next_poll_at = ?2, updated_at = ?3 WHERE id = ?1",
        params![job_id, next_poll_at, now_iso()],
    )?;
    Ok(())
}

/// 提交遇到可重试错误：退回队列并延迟到 next_poll_at 之后再次派发。
pub fn requeue_after_failure(
    conn: &Connection,
    job_id: &str,
    error_type: &str,
    error_message: &str,
    next_poll_at: &str,
) -> AppResult<()> {
    let now = now_iso();
    let changed = conn.execute(
        "UPDATE generation_jobs SET status = 'queued', progress = 0, remote_task_id = NULL, error_type = ?2, error_message = ?3, next_poll_at = ?4, updated_at = ?5 WHERE id = ?1 AND status = 'submitting'",
        params![job_id, error_type, error_message, next_poll_at, now],
    )?;
    if changed == 0 {
        return Ok(());
    }
    finish_latest_attempt(
        conn,
        job_id,
        "failed",
        Some(error_type),
        Some(error_message),
        None,
    )?;
    Ok(())
}

/// 启动恢复：提交中却没有远端 id 的任务无法确认是否已在远端扣费，标记为 unknown 避免自动重发。
pub fn recover_interrupted(conn: &Connection) -> AppResult<usize> {
    let changed = conn.execute(
        "UPDATE generation_jobs SET status = 'unknown', error_type = 'provider_unknown', error_message = '应用在提交过程中退出，远端状态未知，请手动重试', updated_at = ?1 WHERE status = 'submitting' AND remote_task_id IS NULL",
        params![now_iso()],
    )?;
    Ok(changed)
}
