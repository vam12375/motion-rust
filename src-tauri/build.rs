fn main() {
    // 开发模式下，Tauri 会将 Dock 图标嵌入可执行文件。
    println!("cargo:rerun-if-changed=icons");
    tauri_build::build()
}
