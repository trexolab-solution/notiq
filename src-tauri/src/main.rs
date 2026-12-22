// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Started by the browser for native messaging (autofill): bridge only, no UI.
    if notiq_lib::autofill::is_native_host_launch() {
        notiq_lib::autofill::run_native_host();
        return;
    }
    // Started by ssh as `ProxyCommand`: bridge only, no UI.
    let args: Vec<String> = std::env::args().collect();
    if let Some(name) = notiq_lib::ssh_terminal::proxy::wanted(&args) {
        std::process::exit(notiq_lib::ssh_terminal::proxy::run(name));
    }
    // Started by an AI agent as its MCP server: bridge only, no UI.
    if notiq_lib::ssh_terminal::mcp::wanted(&args) {
        std::process::exit(notiq_lib::ssh_terminal::mcp::run());
    }
    // Started through UAC / pkexec to read and save one protected file: no UI.
    if let Some(request) = notiq_lib::elevated::wanted(&args) {
        std::process::exit(notiq_lib::elevated::run_helper(request));
    }
    notiq_lib::run()
}
