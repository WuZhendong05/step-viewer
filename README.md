# STEP 零件查看与加工特征高亮工作台

面向工程评审的浏览器工作台：查看 STEP / STL / 3MF / DXF / URDF / SRDF / SDF 模型，加载"报价版"加工特征识别 JSON 并在模型上高亮对应加工面；同时提供对外 HTTP 上传 API，供业务系统提交 STEP + 特征 JSON，换取一个可直接打开查看的浏览器 URL。

## 功能特性

- **模型查看**：在浏览器中打开 STEP/STL/3MF/DXF/URDF/SRDF/SDF 文件（Three.js 渲染）；对 STEP 模型启用零依赖二进制 GLB 快速解析、单次拉取复用拓扑，非 STEP 格式（DXF / URDF / SRDF / SDF / STL / 3MF / Implicit CAD）通过 `React.lazy` 与动态 `import()` 按需懒加载。
- **加工特征高亮**：加载 `特征识别 JSON`（报价版），按 `relatedEntityIds` 关联到 GLB 拓扑面并高亮。
- **纯 OCP 构建与内联实体注入**：STEP 由 `cadgen`（纯 OCP 通道，跳过 `build123d` 冷导入）构建 GLB 并在生成阶段直接内联注入 `stepEntityId` 与 `.glb.gz` 预压缩侧车（4.7×–5.7× 体积压缩）；`tools/step_feature_augment.py` 保留作为历史无列 GLB 的兜底兼容。
- **后台预热与优先级调度（默认开启）**：上传 API 同步落盘并触发 `heapq` 优先级工作池预热（交互请求优先于后台预热），配合跨任务 SHA256 硬链接去重缓存（`_cache/`），重复上传秒级复用；用户打开 URL 时通过单跳 `GET /__cad/bootstrap` 与 `gzip`/`immutable` 协商实现首帧秒开。可 `--no-prewarm` 关闭预热。
- **对外资产 API**（`server_py/api_server.py`，端口 8420）：内网无鉴权 REST API（`/api/v1/assets`），拉取 `stepUrl` → 内容寻址去重 → 构建 `.glb.gz` 上传 OSS → 返回 `/embed?key=<sha256>`。
- **双 URL 形态**：
  - *embed 模式*（对外业务系统集成）：`http://<host>:3245/embed?key=<assetKey>`（浏览器直拉 OSS 渲染）
  - *path 模式*（本地/可信浏览）：`http://<host>:3245/D:/...?file=...`

## 架构总览

```
业务系统 ──POST /api/v1/assets──▶ 资产 API(:8420, 内网无鉴权)
                                      │ 拉取 stepUrl / SHA256 去重 / 写 MySQL
                                      │ 触发构建并上传 OSS (glb.gz + assembly.json)
                                      ▼
用户浏览器 ──打开 embedUrl──▶ 查看器(:3245) ──直拉 OSS 产物──▶ Three.js 渲染
```

- **8420 资产 API**：面向业务系统（程序），负责建档、查态、去重、注入特征 JSON、触发异步预构建。
- **3245 查看器**：面向最终用户（浏览器），提供静态页面与后台 `cadgen`（OCP）构建 worker；前端渲染模型直接从 OSS 拉取，不经后端转发。
- 代码层：`viewer/` 是唯一应用目录；`server_py/` 为 Python 后端（http.server + cadgen 桥接），`src/` 为 React 前端。

## 目录结构

| 目录 | 内容 | 是否入库 |
|---|---|---|
| `viewer/` | 应用：前端 `src/`、后端 `server_py/`、构建 `dist/`、测试、`packages/cadgen` | ✅ 源码入库 |
| `tools/` | `prune_cache.py`（GLB 缓存安全清理）、`verify_inline_entity_ids.py`（实体 ID 回归校验）、`step_feature_augment.py`（兼容兜底）、`deploy/`（ECS 一键部署） | ✅ 入库 |
| `samples/` | 示例 STEP 与特征识别结果（真实零件数据） | ❌ 不入库（本地） |
| `step/` | 批量零件 STEP（真实零件） | ❌ 不入库（本地） |
| `uploads/` | 运行时上传数据 | ❌ 不入库（本地） |
| `docs/` | 规范/对接文档（含敏感信息） | ❌ 不入库（本地） |
| `.workbuddy/` | agent 记忆、机器相关 | ❌ 不入库（本地） |

> 规则：**只提交源码**；CAD 零件数据、运行时数据、密钥、构建产物一律不入库（见 `.gitignore`）。

## 快速开始

环境搭建（CAD Python 环境等）见 **[SETUP.md](./SETUP.md)**。安装完成后：

```powershell
# 终端 1：启动查看器（用含 OCP 的 CAD 环境 Python）
cd viewer
set PYTHONPATH=%CD%
<CAD_PYTHON> -m server_py.server --host 0.0.0.0 --port 3245

# 终端 2：启动资产 API（内网无鉴权；需先配置 secrets/oss.json）
cd viewer
set PYTHONPATH=%CD%
python -m server_py.api_server --port 8420 --host 0.0.0.0 --viewer-host <本机IP> --viewer-port 3245
```

自检：

```powershell
curl http://127.0.0.1:3245/__cad/server    # 查看器
curl http://127.0.0.1:8420/healthz          # 资产 API
```

提交 STEP URL 并获取预览链接（`/api/v1/assets`）：

```bash
curl -X POST http://<host>:8420/api/v1/assets \
  -H "Content-Type: application/json" \
  -d '{"stepUrl":"https://.../part.step"}'
# → {"key":"<sha256>","status":"building|ready","embedUrl":"http://<host>:3245/embed?key=<sha256>"}
```

### 双时序：features 可随建档传入，也可事后追加

```bash
# 时序一：建档时一并传入 features（可指定 featureScope，默认 default）
curl -X POST http://<host>:8420/api/v1/assets \
  -H "Content-Type: application/json" \
  -d '{"stepUrl":"https://.../part.step","featureScope":"quote_v1","features":{...}}'

# 时序二：先建档看图，特征识别完成后再按 key 注入（幂等覆盖）
curl -X PUT http://<host>:8420/api/v1/assets/<key>/features/quote_v1 \
  -H "Content-Type: application/json" \
  --data-binary "@特征识别.json"
```

约束：`relatedEntityIds` 是**该 STEP 文件**的实体编号，注入的 JSON 必须与该 `key` 对应的 STEP 配对；主路径（纯 3D 预览）不依赖特征路径。

## 常用命令

```bash
cd viewer
npm install          # 前端依赖
npm run build        # 生产构建（产出 dist/，查看器 serve 模式需要）
npm run dev          # Vite 开发模式（HMR，127.0.0.1:3245）
npm run test         # JS 测试（node run-tests.mjs）
npm run serve        # 低层 Python 后端直启
npm run serve:api    # 资产 API 直启
```

Python 后端测试：

```powershell
set PYTHONPATH=viewer;viewer\packages\cadgen\src
python -m unittest viewer/server_py/tests/test_api_server.py viewer/server_py/tests/test_worker.py viewer/server_py/tests/test_export.py viewer/server_py/tests/test_task_resolve.py viewer/server_py/tests/test_step_sidecar.py viewer/server_py/tests/test_server_startup.py viewer/server_py/tests/test_perf_governance.py -v
```

> Node 24+ 下可直接对 `viewer/src` 与 `viewer/scripts` 下的 `*.test.js` / `*.test.mjs` 运行 `node --test`；`npm run test` 调用的 `viewer/scripts/run-tests.mjs` 兼容旧版 Node 模块参数。

## ECS 部署与缓存治理

- **阿里云 ECS 一键部署 / 增量更新**（Ubuntu 20.04/22.04/24.04 x86_64）：参见 [tools/deploy/deploy-from-codeload.sh](tools/deploy/deploy-from-codeload.sh)（要求仓库可访问，保留 `uploads/` / `logs/` / `secrets/`）：

```bash
# 已有环境增量更新 + 端到端自检
sudo bash /opt/step-viewer/tools/deploy/deploy-from-codeload.sh --skip-deps --selftest
```

- **GLB 缓存安全清理**（仅清理可再生的 `__cadgen__` 与 `_cache` 目录，绝不删除 `.step`/`.stp`、`job.json` 或 `*特征*.json`）：

```bash
python tools/prune_cache.py --max-gb 100 --max-days 30 --dry-run
python tools/prune_cache.py --max-gb 100 --max-days 30
```

## 接口文档索引

完整的对外接口契约（`POST /api/v1/assets`、`GET /api/v1/assets/{key}`、`POST /api/v1/assets/batch-status`、`PUT /api/v1/assets/{key}/features[/{scope}]`、`/healthz`）在**本地** `docs/3D预览服务对接说明_v2.md`（该目录不入库；需要时向维护者索取）。

## 协作约定

- 分支：`main`；功能开发可开短命分支 + PR 评审。
- 提交信息：`feat(api): ...` / `fix(server): ...` / `chore: ...` 前缀。
- **红线**：不要提交 `samples/`、`step/`、`uploads/`、`__cadgen__/`、`.env`、密钥文件、`docs/`；不要 `git add -f` 绕过 `.gitignore`。
- 机器专属路径不入库：用环境变量/占位符（如 `$CAD_PYTHON`、`secrets/oss.json`）。

## 安全与部署

- 查看器 3245 与资产 API 8420 均面向**可信内网部署**（无鉴权），请勿直接暴露到公网；如需公网或跨网访问，应置于带鉴权的反向代理之后。
- `secrets/oss.json`、`secrets/mysql.json` 等凭据文件严禁入库。
- `--debug` 仅开发/联调开启（会向调用方返回完整错误详情）。
