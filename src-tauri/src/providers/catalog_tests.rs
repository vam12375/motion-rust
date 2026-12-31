use super::*;
use crate::batch;
use crate::project::{model::CreateProjectInput, service as projects};
use crate::providers::{reference, registry};
use crate::queue::model::{Job, JobDetail};
use crate::queue::{repository as jobs, service::QueueService};
use crate::storage::db::Db;
use serde_json::json;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

fn input(value: Value) -> GatewayConfigInput {
    serde_json::from_value(value).unwrap()
}

// reload_runtime 会替换整个进程共享的供应商目录。
struct CatalogGuard {
    _lock: MutexGuard<'static, ()>,
    previous: Catalog,
}

fn isolate_catalog() -> CatalogGuard {
    static LOCK: Mutex<()> = Mutex::new(());
    let guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let catalog = CATALOG.read().unwrap();
    CatalogGuard {
        _lock: guard,
        previous: Catalog {
            providers: catalog.providers.clone(),
            routes: catalog.routes.clone(),
        },
    }
}

impl Drop for CatalogGuard {
    fn drop(&mut self) {
        std::mem::swap(&mut *CATALOG.write().unwrap(), &mut self.previous);
    }
}

fn read_request(stream: &TcpStream) -> (String, Value) {
    stream
        .set_read_timeout(Some(Duration::from_secs(4)))
        .unwrap();
    let mut reader = BufReader::new(stream);
    let mut headers = String::new();
    while !headers.ends_with("\r\n\r\n") {
        assert_ne!(reader.read_line(&mut headers).unwrap(), 0);
    }
    let headers = headers.to_ascii_lowercase();
    let len = headers
        .lines()
        .find_map(|line| line.strip_prefix("content-length: "))
        .map(|len| len.parse::<usize>().unwrap())
        .unwrap_or(0);
    let mut body = vec![0; len];
    reader.read_exact(&mut body).unwrap();
    let body = if body.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&body).unwrap()
    };
    (headers, body)
}

fn respond(mut stream: TcpStream, status: &str, body: &str) {
    write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
    .unwrap();
}

/// 用本机临时端口捕获一次真实请求，不使用用户的密钥与远端额度。
fn capture_submit() -> (String, std::thread::JoinHandle<(String, Value)>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let capture = std::thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        let request = read_request(&stream);
        respond(stream, "200 OK", r#"{"id":"video-test"}"#);
        request
    });
    (url, capture)
}

#[test]
fn profile_isolation_first_frame_and_pinned_queue() {
    let _guard = isolate_catalog();
    let db = Db::open_in_memory().unwrap();
    let root = std::env::temp_dir().join(new_id());
    std::fs::create_dir_all(&root).unwrap();
    let (url, capture) = capture_submit();
    let (id, job_id, project_id) = db.with_conn(|conn| {
        // 模拟旧版本的单一 Tokon 帐户，另增供应商，四个能力各自选路。
        keychain::set_secret("tokon.apiKey", "original-test-token")?;
        reload_runtime(conn)?;
        assert!(list().providers[0].has_key);
        let legacy = update_config(conn, input(json!({"baseUrl":"https://tokon.tech/v1/","imageModel":"images-b","videoModel":"happywan-b"})))?;
        assert_eq!(legacy.id, "tokon");
        assert!(legacy.has_key);
        let video = update_config(conn, input(json!({"id":"", "displayName":"A", "baseUrl":url, "apiKey":"channel-a-test-token", "videoModel":"seedance-a", "videoResolution":"720p"})))?;
        let id = video.id;
        let route = GatewayRoutes { video: id.clone(), anthropic: id.clone(), ..GatewayRoutes::default() };
        set_routes(conn, route.clone())?;
        assert!(set_routes(conn, GatewayRoutes { image: "unknown".into(), ..route }).is_err());
        assert!(delete(conn, &id).is_err());
        assert!(update_config(conn, input(json!({"id":id, "baseUrl":"https://new.example"}))).is_err());
        reload_runtime(conn)?;
        assert_eq!(select(None, |routes| &routes.image)?.key()?, "original-test-token");
        assert_eq!(select(None, |routes| &routes.anthropic)?.key()?, "channel-a-test-token");
        assert_eq!(select(Some(&id), |routes| &routes.openai)?.id, id);
        assert!(select(Some("unknown"), |routes| &routes.openai).is_err());
        assert_eq!(registry::list_info()[0].id, id);
        assert!(registry::find_model(&id, "seedance-a").unwrap().supports_image_to_video);
        assert!(!registry::find_model("tokon", "happywan-b").unwrap().supports_image_to_video);
        let public = serde_json::to_value(list()).unwrap();
        assert_eq!(public["providers"][1]["displayName"], "A");
        assert_eq!(public["providers"][1]["videoModel"], "seedance-a");
        assert_eq!(public["routes"]["video"], id);
        let sql: String = conn.query_row("SELECT GROUP_CONCAT(config) FROM provider_configs", [], |row| row.get(0))?;
        assert!(!sql.contains("test-token"));
        assert!(!public.to_string().contains("test-token"));

        let project = projects::create(conn, &root, CreateProjectInput {name: "首帧测试".into(), aspect_ratio: "16:9".into()})?;
        let project_root = Path::new(&project.root_dir);
        let frame_path = project_root.join("assets").join("start.png");
        let mut encoder = png::Encoder::new(std::fs::File::create(&frame_path)?, 2, 2);
        encoder.set_color(png::ColorType::Rgb);
        encoder.write_header().unwrap().write_image_data(&[0; 12]).unwrap();
        let image = crate::assets::service::register_generated(conn, &project.id, "test", "assets/start.png")?;
        assert!(reference::resolve(conn, "wrong-project", project_root, &image.id).is_err());
        let frame = std::fs::read(&frame_path)?;
        let checked = reference::resolve(conn, &project.id, project_root, &image.id)?;
        std::fs::write(&frame_path, b"not an image file")?;
        assert!(checked.data_url().is_err());
        assert!(reference::resolve(conn, &project.id, project_root, &image.id).is_err());
        std::fs::write(&frame_path, &frame)?;
        std::fs::OpenOptions::new().write(true).open(&frame_path)?.set_len(30_000_001)?;
        assert!(reference::resolve(conn, &project.id, project_root, &image.id).is_err());
        std::fs::write(&frame_path, frame)?;
        let mut spec = json!({"name":"首帧测试", "promptLines":[{"prompt":"high tide", "referenceAssetId":image.id}]});
        spec["providerId"] = "tokon".into();
        assert!(batch::service::create(conn, &project.id, serde_json::from_value(spec.clone()).unwrap()).is_err());
        spec["providerId"] = Value::Null;
        let detail = batch::service::create(conn, &project.id, serde_json::from_value(spec).unwrap())?;
        let job = &detail.jobs[0];
        assert_eq!(job.provider_id, id);
        assert_eq!(job.params["referenceAssetId"], image.id);
        assert!(crate::assets::service::delete(conn, &image.id).unwrap_err().to_string().contains("首帧"));
        assert!(frame_path.is_file());
        assert!(!job.params.to_string().contains("base64"));
        assert!(!job.params.to_string().contains("test-token"));
        set_routes(conn, GatewayRoutes::default())?;
        assert!(delete(conn, &id).is_err());
        assert!(update_config(conn, input(json!({"id":id, "baseUrl":"https://new.example", "apiKey":"new-key"}))).is_err());
        // 入队之后切换默认供应商、协议和分辨率，派发仍须使用入队时的目标与参数。
        update_config(conn, input(json!({"id":id, "baseUrl":url, "videoApi":"happywan", "videoResolution":"480p"})))?;
        Ok((id, job.id.clone(), project.id))
    }).unwrap();
    let queue = Arc::new(QueueService::new(db.clone(), Arc::new(|_, _| {})));
    let dispatch = |status: &str| {
        tauri::async_runtime::block_on(async {
            queue.tick().await.unwrap();
            for _ in 0..200 {
                let job = db.with_conn(|conn| jobs::get_job(conn, &job_id)).unwrap();
                if job.status == status {
                    return job;
                }
                if job.status == "failed" {
                    panic!("{:?}", job.error_message);
                }
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
            panic!("任务未进入 {status}");
        })
    };
    dispatch("running");
    let (headers, body) = capture.join().unwrap();
    assert!(headers.starts_with("post /api/v3/contents/generations/tasks "));
    assert!(headers.contains("authorization: bearer channel-a-test-token"));
    assert_eq!(body["model"], "seedance-a");
    assert_eq!(body["resolution"], "720p");
    assert_eq!(body["content"][1]["role"], "first_frame");
    assert!(
        body["content"][1]["image_url"]["url"]
            .as_str()
            .unwrap()
            .starts_with("data:image/png;base64,")
    );
    db.with_conn(|conn| {
        jobs::mark_canceled(conn, &job_id)?;
        update_config(
            conn,
            input(json!({"id":id, "baseUrl":"https://new.example", "apiKey":"new-key"})),
        )?;
        reload_runtime(conn)?;
        assert_eq!(select(Some(&id), |r| &r.video)?.key()?, "new-key");
        assert!(keychain::get_secret(&account(&id))?.is_none());
        jobs::reset_for_retry(conn, &job_id)?;
        Ok(())
    })
    .unwrap();
    let failed = dispatch("failed");
    assert!(failed.error_message.unwrap().contains("地址已变更"));
    db.with_conn(|conn| {
        let current = select(Some(&id), |r| &r.video)?;
        delete(conn, &id)?;
        assert!(registry::get(&id).is_none());
        assert!(keychain::get_secret(&account(&current.connection_id))?.is_none());
        assert_eq!(select(None, |r| &r.image)?.key()?, "original-test-token");
        keychain::delete_secret("tokon.apiKey")?;
        assert_eq!(jobs::list_jobs(conn, &project_id)?[0].provider_id, id);
        crate::assets::service::delete(conn, failed.params["referenceAssetId"].as_str().unwrap())?;
        Ok(())
    })
    .unwrap();
    std::fs::remove_dir_all(root).unwrap();
}

struct QueueCase {
    _guard: CatalogGuard,
    root: PathBuf,
    listener: TcpListener,
    job: Job,
}

impl QueueCase {
    fn new() -> Self {
        let guard = isolate_catalog();
        let root = std::env::temp_dir().join(new_id());
        std::fs::create_dir_all(&root).unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let db = Db::open(&root.join("jobs.db")).unwrap();
        let job = db.with_conn(|conn| {
            let provider = update_config(conn, input(json!({
                "id":"", "displayName":"本机测试", "baseUrl":url,
                "apiKey":"local-test-token", "videoModel":"seedance-test"
            })))?;
            let project = projects::create(conn, &root, CreateProjectInput {
                name: "队列恢复".into(), aspect_ratio: "16:9".into(),
            })?;
            let spec = json!({"name":"批次", "providerId":provider.id, "promptLines":[{"prompt":"test"}]});
            let batch = batch::service::create(conn, &project.id, serde_json::from_value(spec).unwrap())?;
            Ok(batch.jobs.into_iter().next().unwrap())
        }).unwrap();
        Self {
            _guard: guard,
            root,
            listener,
            job,
        }
    }

    fn open(&self) -> (Db, Arc<QueueService>) {
        let db = Db::open(&self.root.join("jobs.db")).unwrap();
        db.with_conn(|conn| reload_runtime(conn)).unwrap();
        let queue = Arc::new(QueueService::new(db.clone(), Arc::new(|_, _| {})));
        (db, queue)
    }

    // 每次派发只处理一个完整请求。断线时也先读完 POST 请求体。
    async fn step(
        &self,
        queue: &Arc<QueueService>,
        method: &str,
        reply: Option<(&str, &str)>,
    ) -> JobDetail {
        let deadline = Instant::now() + Duration::from_secs(5);
        let stream = loop {
            // 上一步可能已写库，但派发锁还没释放。模拟应用的周期性 tick。
            queue.tick().await.unwrap();
            match self.listener.accept() {
                Ok((stream, _)) => break stream,
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    assert!(Instant::now() < deadline, "未收到 {method} 请求");
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
                Err(e) => panic!("{e}"),
            }
        };
        stream.set_nonblocking(false).unwrap();
        let (headers, body) = read_request(&stream);
        assert!(headers.contains("authorization: bearer local-test-token"));
        let pending = if method == "POST" {
            assert!(headers.starts_with("post /api/v3/contents/generations/tasks "));
            assert_eq!(body["model"], "seedance-test");
            "submitting"
        } else {
            assert!(headers.starts_with("get /api/v3/contents/generations/tasks/video-test "));
            "running"
        };
        match reply {
            Some((status, body)) => respond(stream, status, body),
            None => drop(stream),
        }
        loop {
            let detail = queue.job_detail(self.job.id.clone()).await.unwrap();
            if detail.job.status != pending || detail.job.progress > 0.0 {
                return detail;
            }
            assert!(Instant::now() < deadline, "未完成 {method} 请求");
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    fn assert_no_more_requests(&self) {
        assert_eq!(
            self.listener.accept().unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
    }
}

impl Drop for QueueCase {
    fn drop(&mut self) {
        keychain::delete_secret(&account(&self.job.provider_id)).unwrap();
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

#[test]
fn received_post_then_disconnect_is_not_resubmitted_even_after_restart() {
    let case = QueueCase::new();
    tauri::async_runtime::block_on(async {
        {
            let (_db, queue) = case.open();
            let detail = case.step(&queue, "POST", None).await;
            assert_eq!(detail.job.status, "unknown");
            assert_eq!(detail.attempts.len(), 1);
            assert_eq!(detail.attempts[0].status, "unknown");
            assert!(detail.attempts[0].error_message.is_some());
            assert!(detail.attempts[0].finished_at.is_some());
        }
        let (db, queue) = case.open();
        queue.recover().await.unwrap();
        assert!(queue.retry_job(case.job.id.clone()).await.is_err());
        let batch = db
            .with_conn(|conn| {
                batch::service::retry_failed(conn, case.job.batch_id.as_ref().unwrap())
            })
            .unwrap();
        assert_eq!(batch.jobs[0].status, "unknown");
        assert!(!batch.jobs[0].can_retry);
        assert_eq!(batch.counts.unknown, 1);
        assert_eq!(batch.counts.retryable, 0);
        queue.tick().await.unwrap();
        let detail = queue.job_detail(case.job.id.clone()).await.unwrap();
        assert_eq!(detail.job.status, "unknown");
        assert_eq!(detail.attempts.len(), 1);
        case.assert_no_more_requests();

        // 待核对时仍需原连接，修改后续任务的协议不应改变已有任务的查询路径。
        db.with_conn(|conn| {
            let id = &case.job.provider_id;
            assert!(delete(conn, id).is_err());
            assert!(
                update_config(
                    conn,
                    input(json!({
                        "id": id, "baseUrl":"https://another.example", "apiKey":"new-key"
                    }))
                )
                .is_err()
            );
            update_config(
                conn,
                input(json!({
                    "id": id, "baseUrl":format!("http://{}", case.listener.local_addr()?),
                    "videoApi":"happywan"
                })),
            )?;
            Ok(())
        })
        .unwrap();
        let reconciled = queue
            .reconcile_job(case.job.id.clone(), Some("video-test".into()), false)
            .await
            .unwrap();
        assert_eq!(reconciled.status, "running");
        assert_eq!(reconciled.remote_task_id.as_deref(), Some("video-test"));
        let tracking = case
            .step(
                &queue,
                "GET",
                Some(("200 OK", r#"{"status":"running","progress":0.5}"#)),
            )
            .await;
        assert_eq!(tracking.job.progress, 0.5);
        assert_eq!(tracking.attempts[0].status, "unknown");
        assert_eq!(
            tracking.attempts[1].provider_job_id.as_deref(),
            Some("video-test")
        );
        case.assert_no_more_requests();
    });
}

#[test]
fn rejected_submissions_back_off_and_stop_after_three_attempts() {
    let case = QueueCase::new();
    let (db, queue) = case.open();
    tauri::async_runtime::block_on(async {
        for n in 1..=3 {
            let detail = case
                .step(
                    &queue,
                    "POST",
                    Some(("429 Too Many Requests", r#"{"message":"slow down"}"#)),
                )
                .await;
            assert_eq!(detail.attempts.len(), n);
            let attempt = &detail.attempts[n - 1];
            assert_eq!(attempt.status, "failed");
            assert_eq!(attempt.error_type.as_deref(), Some("rate_limit"));
            assert!(attempt.error_message.as_ref().unwrap().contains("429"));
            if n == 3 {
                assert_eq!(detail.job.status, "failed");
                assert!(detail.job.can_retry);
                break;
            }
            assert_eq!(detail.job.status, "queued");
            // 核对持久化的退避时间，再让下一次尝试立即到期。
            db.with_conn(|conn| {
                let next: String = conn.query_row(
                    "SELECT next_poll_at FROM generation_jobs WHERE id = ?1",
                    [&case.job.id],
                    |row| row.get(0),
                )?;
                let delay = chrono::DateTime::parse_from_rfc3339(&next).unwrap()
                    - chrono::DateTime::parse_from_rfc3339(&attempt.started_at).unwrap();
                assert!(delay.num_milliseconds() >= 1500 * n as i64);
                conn.execute(
                    "UPDATE generation_jobs SET next_poll_at = NULL WHERE id = ?1",
                    [&case.job.id],
                )?;
                Ok(())
            })
            .unwrap();
        }
        queue.tick().await.unwrap();
        case.assert_no_more_requests();
    });
}

#[test]
fn poll_failure_resumes_with_get_for_the_same_remote_id() {
    let case = QueueCase::new();
    let (_db, queue) = case.open();
    tauri::async_runtime::block_on(async {
        let submitted = case
            .step(&queue, "POST", Some(("200 OK", r#"{"id":"video-test"}"#)))
            .await;
        assert_eq!(submitted.job.status, "running");
        let failed = case
            .step(&queue, "GET", Some(("401 Unauthorized", "{}")))
            .await;
        assert_eq!(failed.job.status, "failed");
        assert!(failed.job.can_retry);
        let resumed = queue.retry_job(case.job.id.clone()).await.unwrap();
        assert_eq!(resumed.status, "running");
        assert_eq!(resumed.remote_task_id.as_deref(), Some("video-test"));
        let running = case
            .step(
                &queue,
                "GET",
                Some(("200 OK", r#"{"status":"running","progress":0.5}"#)),
            )
            .await;
        assert_eq!(running.job.status, "running");
        assert_eq!(running.job.progress, 0.5);
        assert_eq!(running.attempts.len(), 2);
        assert_eq!(running.attempts[0].status, "failed");
        assert_eq!(
            running.attempts[1].provider_job_id.as_deref(),
            Some("video-test")
        );
        case.assert_no_more_requests();
    });
}
