# NetMorph

NetMorph 是一个 Chrome MV3 扩展，用于拦截并重写页面网络资源：

- **Mock 响应**：在请求阶段直接返回自定义状态码、响应头与响应体，不再请求真实服务器。
- **重写响应体**：对响应文本做正则/普通文本替换，支持捕获组 `$1`、整体替换。
- **重定向**：把请求改写到另一个 URL。
- **修改请求/响应头**：按规则设置/覆盖/删除请求头或响应头。
- **页面资源选择**：在配置页选择目标标签页，开启拦截后列出页面加载的资源，点击资源行直接创建规则；Mock 时自动读取现有响应（状态码、响应头、响应体）回填编辑栏。

> 实现方式：通过 `chrome.debugger`（CDP Fetch 域）在浏览器网络层拦截请求与响应，因此可以处理 fetch/XHR、脚本、样式、文档等任意资源。开启拦截时 Chrome 顶部会显示“正在调试此浏览器”提示。

## 安装（开发模式）

```bash
npm run build
```

1. 打开 `chrome://extensions`，开启「开发者模式」。
2. 点击「加载已解压的扩展程序」，选择本仓库的 `dist/` 目录。
3. 需要重新加载时：修改源码 → `npm run build` → 在扩展卡片点击刷新。

## 使用

1. 点击工具栏的 NetMorph 图标，打开当前标签页的拦截开关（或打开「资源与规则配置」页面选择目标标签页后点击「开启拦截」）。
2. 在配置页「页面资源」中搜索/筛选资源，点击某行的「重写 / Mock / 重定向 / 改头」快速生成规则。
3. 在规则编辑器中调整参数并保存；规则变更会实时同步到已开启拦截的标签页。
4. 规则支持 JSON 导入/导出，便于团队共享。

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
│   ├── ui/shared.js           # popup / options 共享常量与工具
│   ├── popup/                 # 工具栏弹窗（拦截开关 + 规则快捷启停）
│   ├── options/               # 配置页（页面资源 + 规则编辑）
│   └── styles/common.css
├── scripts/
│   ├── build.mjs              # 拷贝 src → dist，注入版本号，生成图标
│   ├── lint.mjs               # 零依赖静态检查（语法/JSON/manifest/CSP/路径）
│   ├── icons.mjs              # 纯 Node PNG 图标生成
│   └── package.mjs            # 构建并压缩为 release/netmorph-v<version>.zip
├── test/                      # node:test 单元测试
├── package.json
└── CHANGELOG.md
```

## 开发命令

零运行时依赖，只需要 Node.js >= 18：

| 命令 | 说明 |
| --- | --- |
| `npm run build` | 构建到 `dist/`（注入版本号并生成图标） |
| `npm run watch` | 监听 `src/` 变更自动重新构建 |
| `npm run lint` | 语法/JSON/manifest/HTML 内联脚本/引用路径检查 |
| `npm test` | 运行 `node --test` 单元测试 |
| `npm run check` | lint + test |
| `npm run package` | 构建并生成 `release/netmorph-v<version>.zip` |

版本发布：修改 `package.json` 的 `version` 并同步更新 `CHANGELOG.md`，然后 `npm run check && npm run package`。

## 规则结构

```json
{
  "id": "uuid",
  "name": "规则名称",
  "enabled": true,
  "match": {
    "urlPattern": "*://api.example.com/user/*",
    "method": "GET",
    "resourceTypes": ["XHR", "Fetch"]
  },
  "action": {
    "type": "mockResponse | rewriteBody | redirect | modifyHeaders",
    "...": "按动作类型填写"
  }
}
```

- `match.urlPattern`：对完整 URL 做通配符匹配（`*` 任意字符、`?` 单字符），或以 `regex:` 开头书写正则。
- `match.method`：留空匹配任意方法。
- `match.resourceTypes`：留空匹配全部；`XHR` 与 `Fetch` 视为等价类型。
- 动作字段：
  - `rewriteBody`: `pattern`、`replacement`、`useRegex`、`flags`
  - `mockResponse`: `status`、`contentType`、`body`、`headers`、`addCors`
  - `redirect`: `targetUrl`
  - `modifyHeaders`: `requestHeaders`、`responseHeaders`（`{ op: 'set' | 'remove', name, value }`）

## 实现要点与已知限制

- `Fetch.fulfillRequest` 的响应体按 CDP 要求以 base64 传输。
- `fetch()` 请求在 CDP `Fetch.requestPaused` 中可能上报为 `XHR`，匹配层对 `XHR`/`Fetch` 做等价处理。
- 开启拦截后才会采集资源；开启前的资源通过 `performance` 资源计时回填（仅含 URL/类型，无状态码）。
- 二进制响应体（图片/视频等）不会做文本重写。
- 跨域 OOPIF iframe 内的请求不受页面级调试器拦截。
- 同一标签页不能同时被 DevTools 或其他调试器占用；开启失败时会给出提示。
- 权限仅申请 `debugger`、`storage`、`tabs`，不申请 `scripting`/`activeTab`；如需新增权限请同步更新 `scripts/lint.mjs` 白名单与 README。
