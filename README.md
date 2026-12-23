# NetMorph

NetMorph 是一个 Chrome MV3 扩展，用于拦截并重写页面网络资源：

- **Mock 响应**：在请求阶段直接返回自定义状态码、响应头与响应体，不再请求真实服务器；JSON 响应体支持自动格式化与手动「格式化 JSON」。
- **图标状态**：工具栏图标按标签页区分状态，未激活为灰色，开启拦截后切换为蓝色带绿点图标并显示 `ON` 徽标。
- **重写响应体**：对响应文本做正则/普通文本替换，支持捕获组 `$1`、整体替换。
- **重定向**：把请求改写到另一个 URL，并在跨源重定向时移除源相关敏感请求头。
- **修改请求/响应头**：按规则设置/覆盖/删除请求头或响应头。
- **页面资源选择**：配置页通过左侧菜单在「页面资源」和「规则管理」间切换；选择目标标签页开启拦截后列出页面加载的资源，点击资源行直接创建规则并跳转到规则配置；Mock 时尝试读取已采集的原始响应并回填编辑栏，不会为读取详情额外发请求。
- **规则导入导出**：导入会逐条做完整 Schema/语义校验，规则写入使用跨页面锁避免并发覆盖。

> 实现方式：通过 `chrome.debugger`（CDP Fetch 域）在浏览器网络层拦截请求与响应，因此可以处理 fetch/XHR、脚本、样式、文档等任意资源。开启拦截时 Chrome 顶部会显示“正在调试此浏览器”提示。

## 安装（开发模式）

需要 Node.js 20 或更高版本，无第三方 npm 依赖。

```bash
npm run build
```

1. 打开 `chrome://extensions`，开启「开发者模式」。
2. 点击「加载已解压的扩展程序」，选择本仓库的 `dist/` 目录。
3. 需要重新加载时：修改源码 → `npm run build` → 在扩展卡片点击刷新。

## 使用

1. 点击工具栏的 NetMorph 图标，打开当前标签页的拦截开关（或打开「资源与规则配置」页面选择目标标签页后点击「开启拦截」）。
2. 在配置页「页面资源」中搜索/筛选资源，点击某行的「重写 / Mock / 重定向 / 改头」快速生成规则。
3. 在规则编辑器中调整参数并保存；规则为全局规则，规则变更会实时同步到所有已开启拦截的标签页。
4. 规则支持 JSON 导入/导出，便于团队共享；导出文件包含完整 URL 与 Mock 响应体，请确认不含敏感信息。

## 目录结构

```
netmorph/
├── src/
│   ├── manifest.json          # 扩展清单（版本号由构建脚本从 package.json 注入）
│   ├── background/
│   │   ├── index.js           # Service Worker 入口：调试器管理、消息分发、资源采集
│   │   ├── interceptor.js     # Fetch 请求/响应阶段拦截处理（纯逻辑，可注入 send）
│   │   ├── matcher.js         # URL / 资源类型匹配、拦截阶段与 CDP pattern 生成
│   │   ├── codec.js           # base64、响应体重写、请求/响应头处理
│   │   ├── resources.js       # 页面资源记录、合并与查询
│   │   └── constants.js       # 常量与示例规则
│   ├── shared/
│   │   └── rule-schema.js     # 规则规范化、Schema 与语义校验
│   ├── ui/shared.js           # popup / options 共享常量、消息超时与规则存储锁
│   ├── popup/                 # 工具栏弹窗（拦截开关 + 规则快捷启停）
│   ├── options/               # 配置页（页面资源 + 规则编辑）
│   └── styles/common.css
├── scripts/
│   ├── build.mjs              # 原子构建、注入版本号、生成图标、监听源码
│   ├── lint.mjs               # 零依赖静态检查（语法/JSON/manifest/CSP/路径）
│   ├── icons.mjs              # 纯 Node PNG 图标生成
│   ├── zip.mjs                # 纯 Node 可复现 ZIP 打包
│   └── package.mjs            # lint + test + build 后打包到 release/
├── test/                      # node:test 单元测试
├── package.json
└── CHANGELOG.md
```

## 开发命令

零第三方依赖，只需要 Node.js >= 20：

| 命令 | 说明 |
| --- | --- |
| `npm run build` | 原子构建到 `dist/`（注入版本号并生成图标） |
| `npm run watch` | 监听 `src/` 变更自动重新构建 |
| `npm run lint` | 语法/JSON/manifest/HTML 内联脚本与事件/引用路径检查 |
| `npm test` | 运行 `node --test` 单元测试 |
| `npm run check` | lint + test + build |
| `npm run package` | 自动执行 lint + test + build，并生成 `release/netmorph-v<version>.zip` 与 SHA-256 |

版本发布：修改 `package.json` 的 `version` 并同步更新 `CHANGELOG.md`，然后 `npm run check && npm run package`。打包不依赖系统 `zip` 命令。

## 规则结构

```json
{
  "id": "uuid",
  "name": "规则名称",
  "enabled": true,
  "match": {
    "urlPattern": "exact:https://api.example.com/user?a=1",
    "method": "GET",
    "resourceTypes": ["XHR", "Fetch"]
  },
  "action": {
    "type": "mockResponse | rewriteBody | redirect | modifyHeaders",
    "...": "按动作类型填写"
  }
}
```

- `match.urlPattern`：对完整 URL 做通配符匹配（`*` 任意字符、`?` 单字符）；`regex:` 按正则匹配；`exact:` 按完整字面 URL 匹配。从页面资源创建的规则使用 `exact:`，避免 URL 中的 `?`、`*` 扩大匹配范围。
- `match.method`：留空匹配任意方法。
- `match.resourceTypes`：留空匹配全部；`XHR` 与 `Fetch` 视为等价类型；未知类型显示并匹配为 `Other`。
- 动作字段：
  - `rewriteBody`: `pattern`、`replacement`、`useRegex`、`flags`
  - `mockResponse`: `status`（100-599）、`contentType`、`body`、`headers`、`addCors`
  - `redirect`: `targetUrl`（完整 http/https 地址）
  - `modifyHeaders`: `requestHeaders`、`responseHeaders`（`{ op: 'set' | 'remove', name, value }`）

## 实现要点与边界

- `Fetch.fulfillRequest` 的响应体按 CDP 要求以 base64 传输。
- `fetch()` 请求在 CDP `Fetch.requestPaused` 中可能上报为 `XHR`，匹配层对 `XHR`/`Fetch` 做等价处理。
- 开启拦截后才会采集资源；开启前的资源通过 `performance` 资源计时回填（仅含 URL/类型，无响应体和状态码）。
- 响应体重写遵循保守策略：只在明确文本且 UTF-8 兼容时执行；二进制、非 UTF-8 charset、`EventSource`/`text/event-stream`、204/205/304/206、HEAD 以及超过 5MB 的 Body 会跳过重写，原始响应继续放行。
- 重写后移除 `Content-Length`、`Content-Encoding`、`Transfer-Encoding`、`ETag`、`Content-MD5`、`Digest`、`Content-Range`。
- 资源记录按标签页保存在内存中，主框架导航、detach、标签关闭时清理；资源上限同时约束 request/response 事件。
- 每个 paused 请求通过带超时和终态保护的流程释放；规则或 CDP 操作异常时优先继续原始请求，但仍会在日志中告警。
- 资源详情不会自动重新 `fetch`；仅读取已采集的 `Network.getResponseBody`，并用 `requestId` 精确定位同一次请求。
- 规则读取、导入、保存均经过统一规范化与校验；非法规则不会进入匹配执行路径。
- 跨域 OOPIF iframe 内的请求不受页面级调试器拦截。
- 同一标签页不能同时被 DevTools 或其他调试器占用；开启失败时会给出提示。
- 权限仅申请 `debugger`、`storage`、`tabs`，不申请 `scripting`/`activeTab`；如需新增权限请同步更新 `scripts/lint.mjs` 白名单与 README。
