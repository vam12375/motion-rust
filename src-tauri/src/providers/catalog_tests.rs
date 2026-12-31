use super::*;
use crate::batch;
use crate::project::{model::CreateProjectInput, service as projects};
use crate::providers::{reference, registry};
use crate::queue::{repository as jobs, service::QueueService};
use crate::storage::db::Db;
use serde_json::json;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::path::Path;
use std::time::Duration;

fn input(value: Value) -> GatewayConfigInput {
    serde_json::from_value(value).unwrap()
}

/// 用本机临时端口捕获一次真实请求，不使用用户的密钥与远端额度。
fn capture_submit() -> (String, std::thread::JoinHandle<(String, Value)>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let capture = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(4)))
            .unwrap();
        let mut reader = BufReader::new(&stream);
        let mut headers = String::new();
        while !headers.ends_with("\r\n\r\n") {
            assert_ne!(reader.read_line(&mut headers).unwrap(), 0);
        }
        let headers = headers.to_ascii_lowercase();
        let len: usize = headers
            .lines()
            .find_map(|line| line.strip_prefix("content-length: "))
            .unwrap()
            .parse()
            .unwrap();
        let mut body = vec![0; len];
        reader.read_exact(&mut body).unwrap();
        let response = r#"{"id":"video-test"}"#;
        write!(
            stream,
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            response.len(),
            response
        )
        .unwrap();
        (headers, serde_json::from_slice(&body).unwrap())
    });
    (url, capture)
}

#[test]
fn profile_isolation_first_frame_and_pinned_queue() {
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
        assert_eq!(jobs::list_jobs(conn, &project_id)?[0].provider_id, id);
        crate::assets::service::delete(conn, failed.params["referenceAssetId"].as_str().unwrap())?;
        Ok(())
    })
    .unwrap();
    std::fs::remove_dir_all(root).unwrap();
}
