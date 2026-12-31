use std::fs;
use std::sync::Arc;

use motion_rust_lib::queue::service::{EventEmitter, QueueService};
use motion_rust_lib::{AppState, configure, storage::db::Db};
use serde_json::{Value, json};
use tauri::Manager;
use tauri::ipc::{CallbackFn, InvokeBody};
use tauri::test::{INVOKE_KEY, get_ipc_response, mock_builder, mock_context, noop_assets};
use tauri::webview::InvokeRequest;

fn request(cmd: &str, body: Value) -> InvokeRequest {
    InvokeRequest {
        cmd: cmd.into(),
        callback: CallbackFn(0),
        error: CallbackFn(1),
        url: if cfg!(any(windows, target_os = "android")) {
            "http://tauri.localhost"
        } else {
            "tauri://localhost"
        }
        .parse()
        .unwrap(),
        body: InvokeBody::Json(body),
        headers: Default::default(),
        invoke_key: INVOKE_KEY.to_string(),
    }
}

fn build_app() -> (tauri::App<tauri::test::MockRuntime>, std::path::PathBuf) {
    motion_rust_lib::providers::registry::register_mock_for_tests();
    let temp = std::env::temp_dir().join(format!("motion-rust-ipc-{}", uuid::Uuid::new_v4()));
    let data_dir = temp.join("data");
    let projects_root = data_dir.join("projects");
    fs::create_dir_all(&projects_root).unwrap();
    let db = Db::open(&data_dir.join("motion.db")).unwrap();

    let emit: EventEmitter = Arc::new(|_, _| {});
    let queue = Arc::new(QueueService::new(db.clone(), emit.clone()));
    let app = configure(mock_builder())
        .build(mock_context(noop_assets()))
        .unwrap();
    app.manage(AppState {
        db,
        data_dir,
        projects_root,
        queue,
        emit,
    });
    (app, temp)
}

/// 走真实 IPC 序列化路径，验证命令名、参数名与 camelCase DTO 对齐。
#[test]
fn project_and_settings_commands_roundtrip_over_ipc() {
    let (app, temp) = build_app();
    let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();

    let res = get_ipc_response(&webview, request("projects_list", json!({}))).unwrap();
    let projects: Vec<Value> = res.deserialize().unwrap();
    assert!(projects.is_empty());

    let res = get_ipc_response(
        &webview,
        request(
            "project_create",
            json!({ "input": { "name": "测试项目", "aspectRatio": "9:16" } }),
        ),
    )
    .unwrap();
    let created: Value = res.deserialize().unwrap();
    assert_eq!(created["name"], "测试项目");
    assert_eq!(created["aspectRatio"], "9:16");
    let id = created["id"].as_str().unwrap().to_string();
    assert!(created["rootDir"].as_str().unwrap().ends_with(&id));

    let res = get_ipc_response(&webview, request("project_get", json!({ "id": id }))).unwrap();
    let fetched: Value = res.deserialize().unwrap();
    assert_eq!(fetched["id"], id);

    let res = get_ipc_response(
        &webview,
        request(
            "setting_set",
            json!({ "key": "defaultAspectRatio", "value": "1:1" }),
        ),
    )
    .unwrap();
    let _: Value = res.deserialize().unwrap();

    let res = get_ipc_response(&webview, request("settings_get", json!({}))).unwrap();
    let settings: Value = res.deserialize().unwrap();
    assert_eq!(settings["defaultAspectRatio"], "1:1");

    let res = get_ipc_response(
        &webview,
        request(
            "project_update",
            json!({ "id": id, "input": { "name": "新名字", "aspectRatio": "16:9" } }),
        ),
    )
    .unwrap();
    let updated: Value = res.deserialize().unwrap();
    assert_eq!(updated["name"], "新名字");
    assert_eq!(updated["aspectRatio"], "16:9");

    let res = get_ipc_response(&webview, request("project_delete", json!({ "id": id }))).unwrap();
    let _: Value = res.deserialize().unwrap();

    let res = get_ipc_response(&webview, request("projects_list", json!({}))).unwrap();
    let projects: Vec<Value> = res.deserialize().unwrap();
    assert!(projects.is_empty());

    fs::remove_dir_all(&temp).unwrap();
}

/// 验证画布、分镜、批次与队列命令可以通过 IPC 正常协作。
#[test]
fn canvas_storyboard_and_batch_commands_over_ipc() {
    let (app, temp) = build_app();
    let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();

    let res = get_ipc_response(
        &webview,
        request(
            "project_create",
            json!({ "input": { "name": "IPC 功能测试", "aspectRatio": "16:9" } }),
        ),
    )
    .unwrap();
    let project: Value = res.deserialize().unwrap();
    let project_id = project["id"].as_str().unwrap().to_string();

    // 默认画布（新项目自动创建）
    let res = get_ipc_response(
        &webview,
        request("canvases_list", json!({ "projectId": project_id })),
    )
    .unwrap();
    let canvases: Vec<Value> = res.deserialize().unwrap();
    assert_eq!(canvases.len(), 1);
    assert_eq!(canvases[0]["name"], "画布 1");
    let canvas_id = canvases[0]["id"].as_str().unwrap().to_string();

    // 画布保存与读取
    let graph = json!({
        "nodes": [
            { "id": "n1", "type": "text", "position": { "x": 10, "y": 20 }, "data": { "text": "开场" } },
            { "id": "n2", "type": "videoGen", "position": { "x": 320, "y": 60 }, "data": { "prompt": "夜景" } }
        ],
        "edges": [
            { "id": "e1", "source": "n1", "target": "n2", "edgeType": "reference" }
        ],
        "viewport": { "x": 0, "y": 0, "zoom": 1.0 }
    });
    let res = get_ipc_response(
        &webview,
        request("canvas_save", json!({ "canvasId": canvas_id, "graph": graph })),
    )
    .unwrap();
    let _: Value = res.deserialize().unwrap();

    let res = get_ipc_response(
        &webview,
        request("canvas_load", json!({ "canvasId": canvas_id })),
    )
    .unwrap();
    let loaded: Value = res.deserialize().unwrap();
    assert_eq!(loaded["nodes"].as_array().unwrap().len(), 2);
    assert_eq!(loaded["nodes"][1]["type"], "videoGen");
    assert_eq!(loaded["edges"].as_array().unwrap().len(), 1);

    // 单个节点保存为工作流时不带外部连线，撤销删除时必须能找回它们。
    for (ids, external, count) in [
        (vec!["n1"], false, 0),
        (vec!["n1"], true, 1),
        (vec!["n2"], true, 1),
        (vec!["n1", "n2"], true, 1),
        (vec!["n1", "n2"], false, 1),
    ] {
        let res = get_ipc_response(
            &webview,
            request("canvas_selection_edges", json!({
                "canvasId": canvas_id, "nodeIds": ids, "includeExternal": external
            })),
        ).unwrap();
        let edges: Vec<Value> = res.deserialize().unwrap();
        assert_eq!(edges.len(), count);
        if count == 1 {
            assert_eq!(edges[0], loaded["edges"][0]);
        }
    }

    // 分镜创建 → 批次创建 → 队列状态
    let res = get_ipc_response(
        &webview,
        request(
            "shot_create",
            json!({
                "projectId": project_id,
                "input": {
                    "title": "镜头 1",
                    "prompt": "霓虹街道，慢推",
                    "durationSeconds": 3.0,
                    "aspectRatio": "16:9",
                    "model": "mock-video-v1"
                }
            }),
        ),
    )
    .unwrap();
    let shot: Value = res.deserialize().unwrap();
    let shot_id = shot["id"].as_str().unwrap().to_string();
    assert_eq!(shot["status"], "draft");

    let res = get_ipc_response(
        &webview,
        request(
            "batch_create_from_shots",
            json!({
                "projectId": project_id,
                "input": { "name": "IPC 批次", "shotIds": [shot_id], "providerId": "mock", "model": "mock-video-v1" }
            }),
        ),
    )
    .unwrap();
    let detail: Value = res.deserialize().unwrap();
    assert_eq!(detail["totalJobs"], 1);
    assert_eq!(detail["jobs"].as_array().unwrap().len(), 1);
    let batch_id = detail["id"].as_str().unwrap().to_string();

    let res = get_ipc_response(
        &webview,
        request("providers_list", json!({})),
    )
    .unwrap();
    let providers: Value = res.deserialize().unwrap();
    assert!(providers.as_array().unwrap().iter().any(|item| item["id"] == "mock"));
    assert!(providers.as_array().unwrap().iter().any(|item| item["id"] == "tokon"));

    let res = get_ipc_response(&webview, request("jobs_list", json!({ "projectId": project_id }))).unwrap();
    let jobs: Value = res.deserialize().unwrap();
    assert_eq!(jobs.as_array().unwrap().len(), 1);

    let res = get_ipc_response(
        &webview,
        request("batch_cancel", json!({ "id": batch_id })),
    )
    .unwrap();
    let canceled: Value = res.deserialize().unwrap();
    assert_eq!(canceled["counts"]["canceled"], 1);

    let res = get_ipc_response(
        &webview,
        request("queue_status", json!({})),
    )
    .unwrap();
    let status: Value = res.deserialize().unwrap();
    assert_eq!(status["paused"], false);

    fs::remove_dir_all(&temp).unwrap();
}

#[test]
fn audio_waveform_and_timeline_keyframes_over_ipc() {
    use motion_rust_lib::media::ffmpeg;
    if !ffmpeg::ffmpeg_available() {
        return;
    }
    let (app, temp) = build_app();
    let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let invoke = |cmd: &str, args: Value| -> Value {
        get_ipc_response(&webview, request(cmd, args))
            .unwrap()
            .deserialize()
            .unwrap()
    };
    let project = invoke(
        "project_create",
        json!({ "input": { "name": "音轨", "aspectRatio": "16:9" } }),
    );
    let id = &project["id"];
    let path = temp.join("audio.wav");
    ffmpeg::run_ffmpeg(&[
        "-f".into(),
        "lavfi".into(),
        "-i".into(),
        "anoisesrc=d=1:r=8000:seed=1".into(),
        path.to_string_lossy().into_owned(),
    ])
    .unwrap();
    let assets = invoke("assets_import", json!({ "projectId": id, "sourcePaths": [path] }));
    let asset = &assets[0]["id"];
    let waveform = invoke("asset_waveform", json!({ "id": asset }));
    let peaks = waveform.as_array().unwrap();
    assert_eq!(peaks.len(), 100);
    assert!(peaks.iter().all(|p| (0.0..=1.0).contains(&p.as_f64().unwrap())));
    let frames = json!([{ "time": 0.0, "value": 0.1 }, { "time": 0.8, "value": 1.0 }]);
    let mut input = json!({ "projectId": id, "input": { "clips": [{
        "id": "audio", "projectId": id, "assetId": asset, "track": "audio",
        "duration": 1.0, "volumeKeyframes": frames
    }] } });
    let saved = invoke("timeline_save", input.clone());
    assert_eq!(saved["clips"][0]["volumeKeyframes"], frames);
    input["input"]["clips"][0]["volumeKeyframes"][1]["time"] = json!(2.0);
    assert!(get_ipc_response(&webview, request("timeline_save", input)).is_err());
    let restored = invoke("timeline_load", json!({ "projectId": id }));
    assert_eq!(restored["clips"][0]["volumeKeyframes"], frames);
    fs::remove_dir_all(temp).unwrap();
}
