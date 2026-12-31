use std::collections::HashMap;

use rusqlite::{Connection, OptionalExtension, params};

use crate::error::{AppError, AppResult};
use crate::queue::model::{Job, JobAttempt, NewJob};
use crate::util::{new_id, now_iso};

pub(crate) const JOB_COLUMNS: &str = "id, project_id, batch_id, shot_id, provider_id, model, prompt, negative_prompt, params, status, progress, remote_task_id, output_path, output_asset_id, error_type, error_message, attempt_count, created_at, updated_at, started_at, finished_at, canvas_node_id, source_job_id";

pub(crate) fn can_retry(status: &str) -> bool {
    matches!(status, "failed" | "canceled")
}

pub(crate) fn row_to_job(row: &rusqlite::Row<'_>) -> rusqlite::Result<Job> {
    let params_raw: String = row.get(8)?;
    let status: String = row.get(9)?;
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
        can_retry: can_retry(&status),
        status,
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
        source_job_id: row.get(22)?,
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

/// 新的付费请求使用独立 ID，保留原始模型、连接、分辨率和素材引用快照。
pub fn regenerate(conn: &Connection, job_id: &str) -> AppResult<Job> {
    let tx = conn.unchecked_transaction()?;
    let id = new_id();
    let changed = tx.execute(
        "INSERT INTO generation_jobs (id, source_job_id, project_id, shot_id, canvas_node_id,
            provider_id, model, prompt, negative_prompt, params, created_at, updated_at)
         SELECT ?2, id, project_id, shot_id, canvas_node_id, provider_id, model, prompt,
            negative_prompt, params, ?3, ?3 FROM generation_jobs
         WHERE id = ?1 AND status IN ('failed','canceled','succeeded','unknown')",
        params![job_id, id, now_iso()],
    )?;
    if changed != 1 {
        return Err(AppError::Validation(
            "任务不存在或仍在执行，无法重新生成".into(),
        ));
    }
    let job = get_job(&tx, &id)?;
    if let Some(shot) = &job.shot_id {
        update_shot_status(&tx, shot, "queued", None)?;
    }
    tx.commit()?;
    Ok(job)
}

/// 提交与手动恢复分别记录，后者始终带原远端 ID，不覆盖上次失败的原因。
fn begin_attempt(conn: &Connection, job_id: &str, remote_id: Option<&str>) -> AppResult<i64> {
    let attempt_no: i64 = conn.query_row(
        "UPDATE generation_jobs SET attempt_count = attempt_count + 1 WHERE id = ?1 RETURNING attempt_count",
        [job_id], |row| row.get(0),
    )?;
    conn.execute(
        "INSERT INTO job_attempts (id, job_id, attempt_no, started_at, status, provider_job_id, response_summary)
         VALUES (?1, ?2, ?3, ?4, 'running', ?5, ?6)",
        params![new_id(), job_id, attempt_no, now_iso(), remote_id, remote_id.map(|_| "恢复原任务，未重新提交")],
    )?;
    Ok(attempt_no)
}

pub fn mark_submitting(conn: &Connection, job_id: &str) -> AppResult<i64> {
    let tx = conn.unchecked_transaction()?;
    let changed = tx.execute(
        "UPDATE generation_jobs SET status = 'submitting', progress = 0, error_type = NULL,
            error_message = NULL, next_poll_at = NULL, updated_at = ?2
         WHERE id = ?1 AND status = 'queued' AND remote_task_id IS NULL",
        params![job_id, now_iso()],
    )?;
    if changed == 0 {
        return Ok(0);
    }
    let attempt = begin_attempt(&tx, job_id, None)?;
    tx.commit()?;
    Ok(attempt)
}

/// 提交期间收到取消请求也要持久化返回的 ID，交给下一次调度停止跟踪。
pub fn mark_running(conn: &Connection, job_id: &str, remote_task_id: &str) -> AppResult<bool> {
    let tx = conn.unchecked_transaction()?;
    let changed = tx.execute(
        "UPDATE generation_jobs SET status = CASE WHEN status = 'submitting' THEN 'running' ELSE status END,
            remote_task_id = ?2, started_at = ?3, updated_at = ?3, failures = 0, next_poll_at = NULL
         WHERE id = ?1 AND status IN ('submitting','cancel_requested') AND remote_task_id IS NULL",
        params![job_id, remote_task_id, now_iso()],
    )?;
    if changed == 0 {
        return Ok(false);
    }
    tx.execute(
        "UPDATE job_attempts SET provider_job_id = ?2 WHERE job_id = ?1 AND status = 'running'",
        params![job_id, remote_task_id],
    )?;
    tx.commit()?;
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

/// 文件已完整落盘。即使稍后的素材事务失败，也可单独补登记。
pub fn record_download(conn: &Connection, job_id: &str, output: &str) -> AppResult<bool> {
    let tx = conn.unchecked_transaction()?;
    let status: Option<String> = tx
        .query_row(
            "UPDATE generation_jobs SET output_path = ?2, updated_at = ?3
         WHERE id = ?1 AND status IN ('downloading','cancel_requested') RETURNING status",
            params![job_id, output, now_iso()],
            |row| row.get(0),
        )
        .optional()?;
    if status.is_some() {
        tx.execute(
            "UPDATE job_attempts SET output_path = ?2 WHERE job_id = ?1 AND status = 'running'",
            params![job_id, output],
        )?;
    }
    tx.commit()?;
    Ok(status.as_deref() == Some("downloading"))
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
        "UPDATE generation_jobs SET status = 'failed', error_type = ?2, error_message = ?3, next_poll_at = NULL, finished_at = ?4, updated_at = ?4 WHERE id = ?1 AND status IN ('queued','submitting','running','downloading')",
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
    refresh_shot_after_stop(conn, job_id, "failed")?;
    Ok(true)
}

pub fn mark_canceled(conn: &Connection, job_id: &str) -> AppResult<()> {
    let changed = conn.execute(
        "UPDATE generation_jobs SET status = 'canceled', next_poll_at = NULL, finished_at = ?2, updated_at = ?2
         WHERE id = ?1 AND status IN ('queued','cancel_requested','running','downloading')",
        params![job_id, now_iso()],
    )?;
    if changed > 0 {
        finish_latest_attempt(conn, job_id, "canceled", None, None, None)?;
        refresh_shot_after_stop(conn, job_id, "draft")?;
    }
    Ok(())
}

pub fn mark_unknown(conn: &Connection, job_id: &str, message: &str) -> AppResult<()> {
    let changed = conn.execute(
        "UPDATE generation_jobs SET status = 'unknown', error_type = 'provider_unknown', error_message = ?2,
            next_poll_at = NULL, updated_at = ?3 WHERE id = ?1 AND remote_task_id IS NULL
            AND status IN ('submitting','running','downloading','cancel_requested')",
        params![job_id, message, now_iso()],
    )?;
    if changed > 0 {
        finish_latest_attempt(
            conn,
            job_id,
            "unknown",
            Some("provider_unknown"),
            Some(message),
            None,
        )?;
        refresh_shot_after_stop(conn, job_id, "unknown")?;
    }
    Ok(())
}

/// 一个镜头可能对应多次生成。停止其中一项时保留其它活动任务及已完成的结果。
fn refresh_shot_after_stop(conn: &Connection, job_id: &str, fallback: &str) -> AppResult<()> {
    conn.execute(
        "UPDATE shots SET status = CASE
            WHEN EXISTS(SELECT 1 FROM generation_jobs WHERE shot_id = shots.id AND status IN
                ('queued','submitting','running','downloading','cancel_requested')) THEN 'queued'
            WHEN output_asset_id IS NOT NULL THEN 'done'
            WHEN EXISTS(SELECT 1 FROM generation_jobs WHERE shot_id = shots.id AND status = 'unknown') THEN 'unknown'
            ELSE ?2 END, updated_at = ?3
         WHERE id = (SELECT shot_id FROM generation_jobs WHERE id = ?1)",
        params![job_id, fallback, now_iso()],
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
         WHERE job_id = ?1 AND status = 'running' AND attempt_no = (SELECT MAX(attempt_no) FROM job_attempts WHERE job_id = ?1)",
        params![job_id, status, now_iso(), error_type, error_message, output_path],
    )?;
    Ok(())
}

/// 提交中的任务要等待提交结果，以免丢失远端 ID。待确认任务只能通过核对结束。
pub fn request_cancel(conn: &Connection, job_id: &str) -> AppResult<Job> {
    let tx = conn.unchecked_transaction()?;
    match get_job(&tx, job_id)?.status.as_str() {
        "queued" => mark_canceled(&tx, job_id)?,
        "submitting" | "running" | "downloading" => {
            tx.execute(
                "UPDATE generation_jobs SET status = 'cancel_requested', updated_at = ?2 WHERE id = ?1",
                params![job_id, now_iso()],
            )?;
        }
        _ => {}
    }
    let job = get_job(&tx, job_id)?;
    tx.commit()?;
    Ok(job)
}

/// 仅尚未受理的任务回到创建队列。已受理的任务从查询或素材登记继续。
fn resume(conn: &Connection, job: &Job, remote_id: Option<&str>) -> AppResult<Job> {
    let status = match remote_id {
        None => "queued",
        Some(_) if job.output_path.is_some() => "downloading",
        Some(_) => "running",
    };
    conn.execute(
        "UPDATE generation_jobs SET status = ?2, remote_task_id = ?3,
            progress = CASE WHEN ?3 IS NULL THEN 0 ELSE progress END,
            started_at = CASE WHEN ?3 IS NULL THEN NULL ELSE COALESCE(started_at, ?4) END,
            error_type = NULL, error_message = NULL, finished_at = NULL,
            failures = 0, next_poll_at = NULL, updated_at = ?4 WHERE id = ?1",
        params![job.id, status, remote_id, now_iso()],
    )?;
    if let Some(id) = remote_id {
        begin_attempt(conn, &job.id, Some(id))?;
    }
    if let Some(shot) = &job.shot_id {
        update_shot_status(conn, shot, "queued", None)?;
    }
    get_job(conn, &job.id)
}

pub fn reset_for_retry(conn: &Connection, job_id: &str) -> AppResult<Job> {
    let tx = conn.unchecked_transaction()?;
    let job = get_job(&tx, job_id)?;
    if !job.can_retry {
        return Err(AppError::Validation(if job.status == "unknown" {
            "请先到服务商后台核对该任务是否已受理".into()
        } else {
            "当前任务无法恢复".into()
        }));
    }
    let resumed = resume(&tx, &job, job.remote_task_id.as_deref())?;
    tx.commit()?;
    Ok(resumed)
}

pub fn reconcile(
    conn: &Connection,
    job_id: &str,
    remote_task_id: Option<&str>,
    confirmed_not_accepted: bool,
) -> AppResult<Job> {
    let tx = conn.unchecked_transaction()?;
    let job = get_job(&tx, job_id)?;
    if job.status != "unknown" || job.remote_task_id.is_some() {
        return Err(AppError::Validation("仅待确认任务可核对结果".into()));
    }
    let remote_id = remote_task_id.map(str::trim).filter(|id| !id.is_empty());
    let resolved = match (remote_id, confirmed_not_accepted) {
        (Some(id), false) if crate::providers::valid_remote_task_id(id) => {
            let taken: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM generation_jobs WHERE provider_id = ?1 AND remote_task_id = ?2)",
                params![job.provider_id, id], |row| row.get(0),
            )?;
            if taken {
                return Err(AppError::Validation("该远端任务 ID 已关联其他任务".into()));
            }
            resume(&tx, &job, Some(id))?
        }
        (None, true) => {
            tx.execute(
                "UPDATE generation_jobs SET status = 'canceled', finished_at = ?2, updated_at = ?2,
                 error_type = NULL, error_message = NULL, next_poll_at = NULL WHERE id = ?1",
                params![job_id, now_iso()],
            )?;
            tx.execute(
                "UPDATE job_attempts SET response_summary = '用户已向服务商确认未受理'
                 WHERE job_id = ?1 AND attempt_no = ?2",
                params![job_id, job.attempt_count],
            )?;
            refresh_shot_after_stop(&tx, job_id, "draft")?;
            get_job(&tx, job_id)?
        }
        _ => {
            return Err(AppError::Validation(
                "请填写有效的远端任务 ID，或确认服务商未受理".into(),
            ));
        }
    };
    tx.commit()?;
    Ok(resolved)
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
           FROM generation_jobs WHERE status = 'queued' AND remote_task_id IS NULL AND (next_poll_at IS NULL OR next_poll_at <= ?2)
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
        "UPDATE generation_jobs SET status = 'queued', progress = 0, error_type = ?2, error_message = ?3, next_poll_at = ?4, updated_at = ?5 WHERE id = ?1 AND status = 'submitting' AND remote_task_id IS NULL",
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

/// 中断的提交可能已被受理。已有远端 ID 的旧记录也绝不能再次派发创建请求。
pub fn recover_interrupted(conn: &Connection) -> AppResult<usize> {
    let tx = conn.unchecked_transaction()?;
    let resumed = tx.execute(
        "UPDATE generation_jobs SET status = 'running', next_poll_at = NULL, updated_at = ?1
         WHERE status IN ('queued','submitting','unknown') AND remote_task_id IS NOT NULL",
        [now_iso()],
    )?;
    let interrupted = {
        let mut stmt = tx.prepare(
            "SELECT id FROM generation_jobs WHERE remote_task_id IS NULL
             AND status IN ('submitting','cancel_requested','running','downloading')",
        )?;
        stmt.query_map([], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?
    };
    for id in &interrupted {
        mark_unknown(
            &tx,
            id,
            "应用在提交过程中退出，请先到服务商后台核对是否已受理。",
        )?;
    }
    tx.commit()?;
    Ok(interrupted.len() + resumed)
}
