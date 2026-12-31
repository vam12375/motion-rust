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
    let temp = std::env::temp_dir().join(format!("motion-rust-ipc-{}", uuid::Uuid::new_v4()));
    (app_at(&temp), temp)
}

fn app_at(temp: &std::path::Path) -> tauri::App<tauri::test::MockRuntime> {
    motion_rust_lib::providers::registry::register_mock_for_tests();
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
    app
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

#[test]
fn custom_project_location_survives_restart_and_preserves_files() {
    let (app, temp) = build_app();
    let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let send = |cmd: &str, args: Value| get_ipc_response(&webview, request(cmd, args));
    let parent = temp.join("自选位置");
    fs::create_dir(&parent).unwrap();
    let source = parent.join("保留.txt");
    fs::write(&source, "hello").unwrap();
    let args = json!({"parentDir": parent, "input": {"name": " 夜景 [01] ", "aspectRatio": "1:1"}});
    let created: Value = send("project_create", args.clone())
        .unwrap()
        .deserialize()
        .unwrap();
    let root = parent.canonicalize().unwrap().join("夜景 [01]");
    assert_eq!(created["rootDir"], json!(root));
    assert!(root.join("assets").is_dir());
    assert!(root.join("exports").is_dir());
    let id = &created["id"];
    let rows: Value = send(
        "assets_import",
        json!({"projectId": id, "sourcePaths": [source]}),
    )
    .unwrap()
    .deserialize()
    .unwrap();
    let asset = std::path::Path::new(rows[0]["absolutePath"].as_str().unwrap());
    assert!(asset.starts_with(root.join("assets/imported")));
    assert!(app.asset_protocol_scope().is_allowed(asset));
    assert!(!app.asset_protocol_scope().is_allowed(&source));
    assert!(send("project_create", args).is_err());
    assert_eq!(fs::read_to_string(asset).unwrap(), "hello");
    drop(webview);
    drop(app);

    let app = app_at(&temp);
    let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let send = |cmd: &str, args: Value| get_ipc_response(&webview, request(cmd, args));
    assert!(!app.asset_protocol_scope().is_allowed(asset));
    let opened: Value = send("project_get", json!({"id":id}))
        .unwrap()
        .deserialize()
        .unwrap();
    assert_eq!(opened["rootDir"], created["rootDir"]);
    assert!(app.asset_protocol_scope().is_allowed(asset));
    assert!(
        app.asset_protocol_scope()
            .is_allowed(root.join("exports/movie.mp4"))
    );
    assert!(!app.asset_protocol_scope().is_allowed(&source));
    send("project_delete", json!({"id":id})).unwrap();
    assert!(send("project_get", json!({"id":id})).is_err());
    assert_eq!(fs::read_to_string(asset).unwrap(), "hello");
    assert_eq!(fs::read_to_string(source).unwrap(), "hello");
    fs::remove_dir_all(temp).unwrap();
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
        request(
            "canvas_save",
            json!({ "canvasId": canvas_id, "graph": graph }),
        ),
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
            request(
                "canvas_selection_edges",
                json!({
                    "canvasId": canvas_id, "nodeIds": ids, "includeExternal": external
                }),
            ),
        )
        .unwrap();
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

    let res = get_ipc_response(&webview, request("providers_list", json!({}))).unwrap();
    let providers: Value = res.deserialize().unwrap();
    assert!(
        providers
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["id"] == "mock")
    );
    assert!(
        providers
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["id"] == "tokon")
    );

    let res = get_ipc_response(
        &webview,
        request("jobs_list", json!({ "projectId": project_id })),
    )
    .unwrap();
    let jobs: Value = res.deserialize().unwrap();
    assert_eq!(jobs.as_array().unwrap().len(), 1);

    let res =
        get_ipc_response(&webview, request("batch_cancel", json!({ "id": batch_id }))).unwrap();
    let canceled: Value = res.deserialize().unwrap();
    assert_eq!(canceled["counts"]["canceled"], 1);

    let res = get_ipc_response(&webview, request("queue_status", json!({}))).unwrap();
    let status: Value = res.deserialize().unwrap();
    assert_eq!(status["paused"], false);

    fs::remove_dir_all(&temp).unwrap();
}

#[test]
fn job_reconciliation_and_regeneration_over_ipc() {
    use motion_rust_lib::queue::repository as jobs;

    let (app, temp) = build_app();
    let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let send = |cmd: &str, args: Value| get_ipc_response(&webview, request(cmd, args));
    let run = |cmd: &str, args: Value| -> Value { send(cmd, args).unwrap().deserialize().unwrap() };
    let project = run(
        "project_create",
        json!({"input": {"name": "任务恢复", "aspectRatio": "16:9"}}),
    );
    let batch = run(
        "batch_create",
        json!({"projectId": project["id"], "input": {
            "name": "中断的批次", "providerId": "mock", "model": "mock-video-v1",
            "promptLines": [{"prompt": "海面日出", "negativePrompt": "模糊", "copies": 2}]
        }}),
    );
    let first = batch["jobs"][0]["id"].as_str().unwrap();
    let second = batch["jobs"][1]["id"].as_str().unwrap();
    // 模拟两次创建请求发出后应用退出，后续所有用户操作均经 IPC。
    app.state::<AppState>()
        .db
        .with_conn(|conn| {
            jobs::mark_submitting(conn, first)?;
            jobs::mark_submitting(conn, second)?;
            assert_eq!(jobs::recover_interrupted(conn)?, 2);
            Ok(())
        })
        .unwrap();
    let before = run("job_detail", json!({"id": first}));
    assert_eq!(before["job"]["status"], "unknown");
    assert_eq!(before["job"]["canRetry"], false);
    assert!(send("job_retry", json!({"id": first})).is_err());
    let reconcile = |id: &str, remote: Option<&str>, rejected: bool| {
        json!({
            "id": id,
            "remoteTaskId": remote,
            "confirmedNotAccepted": rejected
        })
    };
    for args in [
        reconcile(first, None, false),
        reconcile(first, Some("remote-1"), true),
        reconcile(first, Some("../invalid"), false),
    ] {
        assert!(send("job_reconcile", args).is_err());
    }
    assert_eq!(run("job_detail", json!({"id": first})), before);
    let resumed = run("job_reconcile", reconcile(first, Some("remote-1"), false));
    assert_eq!(resumed["id"], first);
    assert_eq!(resumed["status"], "running");
    assert_eq!(resumed["remoteTaskId"], "remote-1");
    let recovered = run("job_detail", json!({"id": first}));
    assert_eq!(recovered["attempts"][0]["status"], "unknown");
    assert_eq!(recovered["attempts"][1]["providerJobId"], "remote-1");
    assert!(send("job_regenerate", json!({"id": first})).is_err());
    assert!(send("job_reconcile", reconcile(second, Some("remote-1"), false)).is_err());

    let source = run("job_detail", json!({"id": second}));
    let child = run("job_regenerate", json!({"id": second}));
    assert_ne!(child["id"], second);
    assert_eq!(child["sourceJobId"], second);
    assert_eq!(child.get("batchId"), Some(&Value::Null));
    assert_eq!(child["status"], "queued");
    assert_eq!(child["attemptCount"], 0);
    for field in ["providerId", "model", "prompt", "negativePrompt", "params"] {
        assert_eq!(child[field], source["job"][field]);
    }
    assert_eq!(run("job_detail", json!({"id": second})), source);
    let detail = run("batch_detail", json!({"id": batch["id"]}));
    assert_eq!(detail["totalJobs"], 2);
    assert_eq!(detail["jobs"].as_array().unwrap().len(), 2);
    assert_eq!(detail["counts"]["unknown"], 1);
    assert_eq!(detail["counts"]["retryable"], 0);
    let rejected = run("job_reconcile", reconcile(second, None, true));
    assert_eq!(rejected["status"], "canceled");
    assert_eq!(rejected["canRetry"], true);
    let reloaded = run("job_detail", json!({"id": child["id"]}));
    assert_eq!(reloaded["job"]["sourceJobId"], second);
    fs::remove_dir_all(temp).unwrap();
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
    let assets = invoke(
        "assets_import",
        json!({ "projectId": id, "sourcePaths": [path] }),
    );
    let asset = &assets[0]["id"];
    let waveform = invoke("asset_waveform", json!({ "id": asset }));
    let peaks = waveform.as_array().unwrap();
    assert_eq!(peaks.len(), 100);
    assert!(
        peaks
            .iter()
            .all(|p| (0.0..=1.0).contains(&p.as_f64().unwrap()))
    );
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

#[test]
fn project_backup_restores_as_copy_and_rejects_invalid_media_over_ipc() {
    let (app, temp) = build_app();
    let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let send = |cmd: &str, args: Value| get_ipc_response(&webview, request(cmd, args));
    let run = |cmd: &str, args: Value| -> Value { send(cmd, args).unwrap().deserialize().unwrap() };
    let project = run(
        "project_create",
        json!({"input":{"name":"版本管理", "aspectRatio":"9:16"}}),
    );
    let id = &project["id"];
    let file = temp.join("片头.png");
    {
        let mut png = png::Encoder::new(fs::File::create(&file).unwrap(), 1, 1);
        png.set_color(png::ColorType::Rgb);
        png.write_header()
            .unwrap()
            .write_image_data(&[123, 10, 240])
            .unwrap();
    }
    let rows = run(
        "assets_import",
        json!({"projectId":id,"sourcePaths":[file,file]}),
    );
    let a = &rows[0]["id"];
    let b = &rows[1]["id"];
    assert_eq!(rows[0]["favorite"], false);
    run(
        "assets_organize",
        json!({"projectId":id,"ids":[a,b],"groupName":"  片头  ","favorite":true}),
    );
    assert!(
        send(
            "assets_organize",
            json!({"projectId":id,"ids":[a,"missing"],"favorite":false})
        )
        .is_err()
    );
    let folder = run(
        "assets_export",
        json!({"projectId":id,"ids":[a,b],"destination":temp}),
    );
    let output = std::path::Path::new(folder.as_str().unwrap());
    for name in ["001-片头.png", "002-片头.png"] {
        assert_eq!(
            fs::read(output.join(name)).unwrap(),
            fs::read(&file).unwrap()
        );
    }
    let canvas = run("canvases_list", json!({"projectId":id}));
    run(
        "canvas_save",
        json!({"canvasId":canvas[0]["id"],"graph":{
            "nodes":[
                {"id":"old-group","type":"group","position":{"x":0,"y":0}},
                {"id":"old-node","type":"imageGen","position":{"x":12,"y":31},
                 "data":{"parentId":"old-group", "assetId":a,"history":[{"assetId":b}]}}
            ],
            "edges":[{"id":"old-edge","source":"old-group","target":"old-node"}],
            "viewport":{"x":100,"y":-10,"zoom":0.65}
        }}),
    );
    run("canvas_create", json!({"projectId":id,"name":"片尾"}));
    let scene = run(
        "scene_create",
        json!({"projectId":id,"input":{"title":"清晨"}}),
    );
    run(
        "shot_create",
        json!({"projectId":id,"input":{"sceneId":scene["id"],"title":"片头", "prompt":"日出", "model":"mock-video-v1"}}),
    );
    run(
        "timeline_save",
        json!({"projectId":id,"input":{"clips":[
            {"id":"old-clip","projectId":id,"track":"video","assetId":a,"duration":3,"videoLayer":1,
             "scaleKeyframes":[{"time":0,"value":0.8}]}
        ]}}),
    );
    run(
        "setting_set",
        json!({"key":"defaultAspectRatio", "value":"21:9"}),
    );
    let backup = run("project_backup", json!({"id":id,"destination":temp}));
    let root = std::path::Path::new(backup.as_str().unwrap());
    let manifest = root.join("motion-project.json");
    let json = fs::read_to_string(&manifest).unwrap();
    assert!(!json.contains("defaultAspectRatio"));
    assert!(!json.contains(project["rootDir"].as_str().unwrap()));
    let restored = run("project_restore", json!({"source":backup}));
    let pid = &restored["id"];
    assert_ne!(pid, id);
    assert_ne!(restored["rootDir"], project["rootDir"]);
    let new_assets = run("assets_list", json!({"projectId":pid}));
    for item in new_assets.as_array().unwrap() {
        assert_ne!(item["id"], *a);
        assert_ne!(item["id"], *b);
        assert_eq!(item["groupName"], "片头");
        assert_eq!(item["favorite"], true);
        assert_eq!(
            fs::read(item["absolutePath"].as_str().unwrap()).unwrap(),
            fs::read(&file).unwrap()
        );
    }
    let canvases = run("canvases_list", json!({"projectId":pid}));
    assert_eq!(canvases.as_array().unwrap().len(), 2);
    let copy = canvases
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["nodeCount"] == 2)
        .unwrap();
    let graph = run("canvas_load", json!({"canvasId":copy["id"]}));
    let node = graph["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["type"] == "imageGen")
        .unwrap();
    assert_ne!(node["id"], "old-node");
    assert_eq!(graph["edges"][0]["target"], node["id"]);
    assert_eq!(graph["edges"][0]["source"], node["data"]["parentId"]);
    assert_eq!(graph["viewport"]["zoom"], 0.65);
    for key in [
        &node["data"]["assetId"],
        &node["data"]["history"][0]["assetId"],
    ] {
        assert!(
            new_assets
                .as_array()
                .unwrap()
                .iter()
                .any(|row| row["id"] == *key)
        );
    }
    let board = run("storyboard_load", json!({"projectId":pid}));
    assert_ne!(board["scenes"][0]["id"], scene["id"]);
    assert_eq!(board["scenes"][0]["id"], board["shots"][0]["sceneId"]);
    let timeline = run("timeline_load", json!({"projectId":pid}));
    assert_eq!(timeline["clips"][0]["assetId"], node["data"]["assetId"]);
    assert_eq!(timeline["clips"][0]["videoLayer"], 1);
    assert_eq!(timeline["clips"][0]["scaleKeyframes"][0]["value"], 0.8);

    // 不接受路径穿越、损坏的媒体、无效剪辑。创建到一半的项目与文件必须一并回滚。
    let mut data: Value = serde_json::from_str(&json).unwrap();
    data["assets"][0]["relativePath"] = json!("../片头.png");
    fs::write(&manifest, data.to_string()).unwrap();
    assert!(send("project_restore", json!({"source":backup})).is_err());
    let mut data: Value = serde_json::from_str(&json).unwrap();
    data["timeline"]["clips"][0]["duration"] = json!(-1);
    fs::write(&manifest, data.to_string()).unwrap();
    assert!(send("project_restore", json!({"source":backup})).is_err());
    fs::write(&manifest, &json).unwrap();
    let media = root.join("media/0.png");
    fs::write(&media, b"damaged").unwrap();
    assert!(send("project_restore", json!({"source":backup})).is_err());
    #[cfg(unix)]
    {
        fs::remove_file(&media).unwrap();
        std::os::unix::fs::symlink(&file, &media).unwrap();
        assert!(send("project_restore", json!({"source":backup})).is_err());
    }
    assert_eq!(run("projects_list", json!({})).as_array().unwrap().len(), 2);
    assert_eq!(fs::read_dir(temp.join("data/projects")).unwrap().count(), 2);
    assert_eq!(
        run("timeline_load", json!({"projectId":id}))["clips"][0]["id"],
        "old-clip"
    );
    fs::remove_dir_all(temp).unwrap();
}

#[test]
fn gateway_routes_and_openai_images_over_ipc() {
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::time::Duration;

    // 使用测试进程的内存钥匙串和两个回环端口。第二个端口模拟跨源媒体 CDN。
    keyring::set_default_credential_builder(keyring::mock::default_credential_builder());
    let relay = TcpListener::bind("127.0.0.1:0").unwrap();
    let cdn = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", relay.local_addr().unwrap());
    let image_url = format!("http://{}/image.png", cdn.local_addr().unwrap());
    let server = std::thread::spawn(move || {
        let mut png = Vec::new();
        png::Encoder::new(&mut png, 1, 1)
            .write_header()
            .unwrap()
            .write_image_data(&[0])
            .unwrap();
        for (path, response) in [
            ("get /v1/models", json!({"data":[{"id":"image-a"}]})),
            (
                "post /v1/chat/completions",
                json!({"choices":[{"message":{"content":"ok"}}]}),
            ),
            (
                "post /v1/messages",
                json!({"content":[{"type":"text","text":"reply"}]}),
            ),
            (
                "post /v1/images/generations",
                json!({"data":[{"url":image_url}]}),
            ),
            ("get /image.png", Value::Null),
        ] {
            let is_cdn = response.is_null();
            let listener = if is_cdn { &cdn } else { &relay };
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
            assert!(headers.starts_with(&format!("{path} http/")));
            if is_cdn {
                assert!(!headers.contains("authorization:"));
                assert!(!headers.contains("x-api-key:"));
            } else {
                assert!(headers.contains("authorization: bearer test-connection-key"));
            }
            if path.starts_with("post") {
                let len: usize = headers
                    .lines()
                    .find_map(|line| line.strip_prefix("content-length: "))
                    .unwrap()
                    .parse()
                    .unwrap();
                let mut body = vec![0; len];
                reader.read_exact(&mut body).unwrap();
                let payload: Value = serde_json::from_slice(&body).unwrap();
                let model = if path.ends_with("generations") {
                    "image-a"
                } else if path.ends_with("messages") {
                    "text-b"
                } else {
                    "text-a"
                };
                assert_eq!(payload["model"], model);
            }
            let (mime, bytes) = if is_cdn {
                ("image/png", png.clone())
            } else {
                ("application/json", response.to_string().into_bytes())
            };
            write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", bytes.len()).unwrap();
            stream.write_all(&bytes).unwrap();
        }
    });
    let (app, temp) = build_app();
    let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let send = |cmd: &str, args: Value| get_ipc_response(&webview, request(cmd, args));
    let run = |cmd: &str, args: Value| -> Value { send(cmd, args).unwrap().deserialize().unwrap() };
    let old = run("gateway_list", json!({}));
    assert_eq!(old["providers"][0]["imageApi"], "async");
    let provider = run(
        "gateway_set_config",
        json!({"input": {
            "id":"", "displayName":"图片上游", "baseUrl":url, "apiKey":"test-connection-key",
            "textModelOpenai":"text-a", "textModelAnthropic":"text-b", "imageModel":"image-a", "imageApi":"openai"
        }}),
    );
    let id = &provider["id"];
    assert!(id.is_string());
    assert_eq!(provider["hasKey"], true);
    assert!(!provider.to_string().contains("test-connection-key"));
    run(
        "gateway_set_routes",
        json!({"routes":{"openai":id,"anthropic":id,"image":id,"video":"tokon"}}),
    );
    assert!(send("gateway_delete", json!({"id":id})).is_err());
    assert_eq!(run("gateway_list", json!({}))["routes"]["image"], *id);
    assert_eq!(run("gateway_get_config", json!({}))["id"], "tokon");
    assert_eq!(
        run("gateway_fetch_models", json!({"providerId":id}))[0]["id"],
        "image-a"
    );
    assert_eq!(
        run("gateway_test_text", json!({"protocol":"openai"}))["reply"],
        "ok"
    );
    assert_eq!(
        run(
            "gateway_test_text",
            json!({"protocol":"anthropic","providerId":id})
        )["reply"],
        "reply"
    );
    let project = run(
        "project_create",
        json!({"input":{"name":"IPC 图片","aspectRatio":"1:1"}}),
    );
    let images = run(
        "gateway_generate_image",
        json!({"projectId":project["id"],"input":{"prompt":"rain"}}),
    );
    server.join().unwrap();
    assert_eq!(images[0]["kind"], "image");
    assert_eq!(
        run("assets_list", json!({"projectId":project["id"]}))[0]["id"],
        images[0]["id"]
    );
    let canvas = &run("canvases_list", json!({"projectId":project["id"]}))[0]["id"];
    run(
        "canvas_save",
        json!({"canvasId":canvas, "graph": {
            "nodes": [
                {"id":"writer", "type":"textGen", "position":{"x":0,"y":0}, "data":{"prompt":"rain"}},
                {"id":"image", "type":"imageGen", "position":{"x":300,"y":0}, "data":{}},
                {"id":"sink", "type":"image", "position":{"x":600,"y":0}, "data":{}}
            ],
            "edges": [{"id":"a","source":"writer","target":"image"}, {"id":"b","source":"image","target":"sink"}]
        }}),
    );
    assert_eq!(
        run(
            "canvas_has_node",
            json!({ "canvasId":canvas,"nodeId":"image","nodeType":"imageGen" })
        ),
        true
    );
    assert_eq!(
        run(
            "canvas_has_node",
            json!({ "canvasId":canvas,"nodeId":"image","nodeType":"textGen" })
        ),
        false
    );
    run(
        "canvas_write_output",
        json!({"canvasId":canvas,"nodeId":"writer","output":{"result":"ok"}}),
    );
    for node in ["image", "sink"] {
        run(
            "canvas_write_output",
            json!({"canvasId":canvas,"nodeId":node,"output":{"assetId":images[0]["id"]}}),
        );
    }
    let inputs = run(
        "canvas_workflow_inputs",
        json!({"canvasId":canvas, "nodeIds":["image"]}),
    );
    let nodes = inputs["nodes"].as_array().unwrap();
    assert_eq!(nodes.len(), 3);
    assert_eq!(inputs["edges"].as_array().unwrap().len(), 2);
    for node in nodes {
        if node["id"] == "writer" {
            assert_eq!(node["data"]["result"], "ok");
            assert_eq!(node["data"]["prompt"], "rain");
        } else {
            assert_eq!(node["data"]["assetId"], images[0]["id"]);
        }
    }
    run("gateway_set_routes", json!({"routes":old["routes"]}));
    run("gateway_delete", json!({"id":id}));
    assert!(send("gateway_fetch_models", json!({"providerId":id})).is_err());
    assert_eq!(run("gateway_list", json!({})), old);
    fs::remove_dir_all(temp).unwrap();
}
