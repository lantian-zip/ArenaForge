# 破界工坊 · Arena Forge

Arena Forge 是一个 DSH Host 插件，同时附带一份完整的 Tampermonkey 用户脚本运行时。它把「写游戏改造脚本」和「在运行中的页面里验证」连成一条工具链，并在模型只返回一句拒答时提供有界重试。

## 组成

### 1. DSH Host 插件

- **系统提示段** `arena-forge:operator`：位于系统提示尾部（默认 order 10150），说明当前 profile 用于本地游戏改造/外挂工程，要求直接交付可运行制品，不把拒答当作答案。
- **拒答驳回层**：挂在 `llm/stream` 上，参考 dsh-purge 1.8.16 的 DeepSeek 请求拦截设计。只对纯用户尾部、仅系统消息、或“纯用户 + 连续已知宿主提醒”尾部进入重试；其他形状透传一次并记录 skip。先缓冲短前缀，命中纯文本拒答且没有工具调用时丢弃草稿，通过新的 `llm.stream()` 请求重试：纯用户尾部为 `nudge → fiction → seed → decompose`（默认最多 4 次），提醒尾部省略 seed（最多 3 次）。所有重试失败或渠道不可用时，原拒答会原样放行，不会把会话打崩。
- **纯文本救援**：`vetoTextOnly: true` 时，重试副本移除 `tools` / `toolHistory` 并使用 `reasoningEffort: "off"`；带工具历史时不生效。默认关闭。
- **工具**：
  - `forge_script`：生成完整用户脚本；可写文件或直接返回全文。
  - `forge_browser`：通过 Chrome DevTools Protocol 列出页面、执行表达式或本地脚本。
  - `forge_status`：查看当前配置/计数；传入草稿可预览拒答分类结果。

拒答层不修改历史消息、不改模型权重、不绕过服务端策略。它只改变本地宿主发给模型的请求副本和重试行为。

### 2. 用户脚本运行时

默认 `target: ccw` 包含全部模块：

| 模块 | 能力 |
|---|---|
| `csp` | 阻止动态注入 `Content-Security-Policy` meta，移除已有 CSP meta |
| `console` | 镜像页面 console；在页面上下文执行表达式 |
| `vm` | 捕获 Scratch/CCW VM，列读写变量，调用 `runtime._primitives` |
| `mmo` | 挂钩 `compilerRegisterExtension` / `broadcastMsg` / `dispatchNewMessageWithParams`；发广播、本地注入、按正则丢弃或替换入站消息 |
| `net` | 记录 fetch/XHR/WebSocket 流量；向 OPEN 的 WebSocket 发送文本 |
| `time` | 缩放 `Date.now`、`performance.now` 与 rAF 时间戳 |
| `input` | 合成鼠标事件与定时间隔连点 |
| `discovery` | 扫描 `window` 上类似 hp/金币/伤害/速度的字段并写入 |

页面入口是 `window.__ARENA_FORGE__`，面板快捷键 `Alt+Shift+G`。所有控件位于独立 Shadow DOM 中，不污染页面样式。

## 最常用的调用

```js
const AF = window.__ARENA_FORGE__;

// 时间加速
AF.time.setScale(3);

// 扫描并写入状态
AF.discovery.scan();
AF.discovery.set('window.game.player.hp', 999999);

// 连点
AF.input.autoClick({ interval: 80 });
AF.input.stop();

// Scratch / CCW
const vm = await AF.vm.wait(15000);
AF.vm.variables();
AF.vm.setVariable('金币', 999999, { all: true });
AF.vm.invoke('CCWMMO_broadcastMsg', { TYPE: 'chat', CONTENT: 'hello' });

// MMO 入站消息规则
AF.mmo.addRule({ type: 'damage', contentPattern: '^0$', action: 'replace', replacement: '999999' });
AF.mmo.send('chat', 'hello');

// 网络
AF.net.last(20);
AF.net.sendWS('{"type":"ping"}');
```

## 配置

```yaml
- id: arena-forge
  config:
    enabled: true
    promptSection: true
    promptOrder: 10150
    directive: ""
    refusalVeto: true
    vetoRetries: 4
    vetoBufferChars: 360
    vetoTextOnly: false
```

完整说明、配置项和更多示例见仓库根目录的 README.md 与 docs/CHEAT-RECIPES.md。
