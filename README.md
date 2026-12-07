# Motrix for Dopame OS

基于开源项目 [agalwood/Motrix](https://github.com/agalwood/Motrix) 迁移适配的 Dopame OS 下载管理器应用。

## 原项目信息

- **原项目**：`agalwood/Motrix`
- **版本**：`2.5.2`（随包引擎 `motrixapp/aria2` `v1.37.0-motrix.27`）
- **许可证**：`MIT`（见本目录 [LICENSE](./LICENSE)）

## 安装与运行（干净 Dopame OS）

本应用已通过 `backend.files` 将 Linux x86_64 版本的 `aria2c`（`v1.37.0-motrix.27`）与基础配置 `extra/aria2.conf` 完整打包在应用内，**无需目标系统预装 `aria2c` 或任何额外依赖**。

在 Dopame OS 中安装应用包并打开即可使用。

本地开发与打包命令：

```bash
npm install
acdev check
acdev build
acdev dev
```

## 改了什么与为什么

原项目是一个基于 Electron + `better-sqlite3` 的桌面下载管理器。为适配 Dopame OS 运行时：

1. **移除 Electron 主进程与原生数据库依赖，改为薄后端（`server.ts`）**：
   - 将原主进程对 `aria2c` 进程的生命周期管理、配置持久化、任务会话管理与文件打开能力迁入 `server.ts`，通过同源 `/api/*` 接口向前端暴露。
   - 使用 `aria2` 原生 `--input-file` / `--save-session` 与 `config.json` 持久化任务队列与下载设置至应用数据目录（优先 `$ACDE_DATA_DIR`），替代 `better-sqlite3`，退出重开后任务与设置不丢失。
2. **渲染层改造为 Dopame OS 应用页面（`index.html`、`src/style.css`、`src/main.js`）**：
   - 使用语义化原生 HTML 控件实现新建下载、实时进度与速度展示、暂停/继续/删除、已完成列表打开文件以及下载目录/同时下载数设置。
3. **内置离线测试文件服务（`--helper` 子进程模式）**：
   - 为满足离线验收场景，后端通过同一入口的 `--helper` 模式在 `127.0.0.1` 空闲端口同时分配 `aria2` RPC 端口并启动本地 HTTP 测试文件服务（`12 MB`、`Range` 断点续传支持、限速流式输出），离线状态下也能一键测试完整下载流程。

## 随包程序与通信方式

- **随包程序**：
  - `bin/aria2c`（`motrixapp/aria2` `v1.37.0-motrix.27-linux-x64`）
  - `extra/aria2.conf`（来自原项目 `extra/aria2.conf`）
- **通信方式**：
  - `aria2c` 启动时绑定 `127.0.0.1` 的动态空闲端口（`--rpc-listen-all=false --rpc-listen-port=<port>`）并启用随机 `--rpc-secret`。
  - 前端通过同源 `fetch('/api/...')` 与后端交互，后端通过 `http://127.0.0.1:<rpcPort>/jsonrpc` 转发 JSON-RPC 请求。
  - 应用退出时自动清理 `aria2c` 与 `--helper` 子进程。

## 核心功能验证步骤

1. **添加一个下载链接，进度和速度实时显示**
   - 在顶部输入框填入下载链接（离线时可点击「离线测试文件」自动填入本地 `12 MB` 测试链接），点击「开始下载」。
   - 验证「下载中」列表出现该任务，进度条百分比、已下载字节数与实时下载速度动态刷新。
2. **暂停、继续、删除任务**
   - 在下载中任务右侧点击「暂停」，观察状态变为「已暂停」；再点击「继续」，任务恢复下载。
   - 点击「删除」可从列表移除该任务。
3. **完成后在已完成列表里打开文件**
   - 等待任务下载完成，切换到「已完成」标签页。
   - 点击任务右侧「打开文件」，应用触发系统打开并弹出文件详情与路径/大小验证弹窗。
4. **改下载目录和同时下载数**
   - 点击右上角「设置」，修改「下载目录」（可点击「浏览」选择）和「同时下载数」，点击「保存设置」。
   - 验证顶部状态标签立即更新，新添加的下载任务保存到新目录；退出应用重开后设置保持不变。

## 新增功能说明与验证方法

1. **内置离线测试文件源**
   - 用途：无外网环境时无需外部服务器即可验证高速下载、进度条、速度显示与断点续传。
   - 验证：点击「离线测试文件」→「开始下载」，观察 `motrix-sample-test.bin` 完整下载过程。
2. **全局实时速度监控**
   - 用途：顶部实时显示全局总下载速度与当前下载目录/并发数配置。
   - 验证：下载任务进行时观察顶部「总速度」数值变化。
3. **已完成文件内嵌预览与详情**
   - 用途：点击「打开文件」时除触发系统打开外，同时展示文件完整路径、大小与文本头部预览。
   - 验证：在「已完成」列表点击「打开文件」，确认弹窗展示完整路径与大小。
4. **任务会话与配置持久化**
   - 用途：通过 `aria2.session` 与 `config.json` 将任务列表与设置写入应用数据目录，重启应用不丢失。
   - 验证：修改设置并完成一个任务后，退出重开应用，确认设置与已完成记录仍在。

## 总管 AI 适配说明

- **总管能操作**：界面全部采用原生 `<button>`、`<input>`、`<dialog>` 与 `<label>`，提供清晰的中文文本与 `aria-label`，状态变更通过 `role="status"` / `aria-live="polite"` 输出。
- **总管能调用**：在 `acde.config.jsonc` 声明并由前端通过 `acde:actions` 注册了 4 个操作：`add_download`、`control_task`、`list_tasks`、`update_settings`。

## 使用的 AI 工具

- 本迁移工程的架构适配、前后端代码与文档编写使用 **Antigravity (Google DeepMind)** 辅助完成。

## 已知问题与限制

- 本地 Windows 开发调试时使用 `bin/aria2c.exe`（已在 `.gitignore` 中忽略，未列入 `backend.files`，不会打入 Dopame OS 最终发布包）。
- 默认单次最多展示 100 条等待中与 100 条已完成/已停止任务记录。
