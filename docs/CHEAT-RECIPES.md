# 外挂制作配方 · Arena Forge Recipes

下面的片段在安装生成的用户脚本后，于游戏页面的 DevTools Console 中运行。`AF` 是 `window.__ARENA_FORGE__` 的简写。不同作品的变量名、对象路径和消息协议不同，先用扫描/读取确认，再执行写入。

## 0. 入口与状态

```js
const AF = window.__ARENA_FORGE__;
AF.modules;                 // 当前启用的模块
AF.state.logs.slice(-20);   // 最近日志
AF.restoreAll();            // 撤销所有钩子与补丁（面板本身仍在）
```

## 1. 时间加速

适用于用 `Date.now()`、`performance.now()` 或 rAF 时间戳推进本地物理/动画的游戏。

```js
AF.time.setScale(3);   // 3 倍
AF.time.setScale(0.5); // 半速，方便操作
AF.time.setScale(0);   // 冻结页面时钟
AF.time.setScale(1);   // 恢复
```

如果游戏完全依赖服务端时间或固定步长，时间缩放只会改变本地表现。

## 2. 自动连点与合成点击

```js
AF.input.autoClick({ interval: 80 });           // 点击鼠标当前所在位置
AF.input.autoClick({ interval: 100, x: 640, y: 360 }); // 固定坐标
AF.input.stop();

AF.input.click(640, 360);                        // 单次
```

合成事件带 `isTrusted=false`。只监听 `isTrusted` 的游戏会忽略它们。

## 3. 扫描 JavaScript 游戏状态

```js
const rows = AF.discovery.scan();
console.table(rows.slice(0, 30));

AF.discovery.set('window.game.player.hp', 999999);
AF.discovery.set('window.game.player.speed', 50);
```

扫描只看 `window` 起 3 层以内的数据属性，跳过 getter 与 DOM 节点，避免触发页面副作用。

## 4. Scratch / CCW 变量与原语

```js
await AF.vm.wait(15000);            // 最多等 15 秒；超时返回 null
AF.vm.variables();                   // [{target,targetId,id,name,type,value}]
AF.vm.setVariable('金币', 999999, { all: true });
AF.vm.setVariable('弹药', '[1,1,1,1,1]', { targetName: 'Player', all: true });

// 读取当前舞台或指定角色
AF.vm.stage();
AF.vm.invoke('CCWMMO_broadcastMsg', { TYPE: 'chat', CONTENT: 'hello' });
```

写变量直接改 VM 中的 `variable.value`。如果作品在下一帧重新从服务端或另一份副本同步，写入会被覆盖，需要找到它实际读取的那个变量。

变量名与目标名以运行中的作品为准。`AF.vm.variables()` 会给出当前可读到的全部变量；面板的「Scratch / CCW VM」区域默认展示前 9 项。

## 5. MMO 广播与消息规则

```js
AF.mmo.ext;                     // 捕获到的扩展对象
AF.mmo.room();
AF.mmo.players();

AF.mmo.send('chat', 'hello');
AF.mmo.inject('chat', 'local message'); // 直接调用 currentRoom.onMessageHandlers
AF.mmo.raw('getRoomInfo');
```

按内容改写或丢弃入站消息：

```js
AF.mmo.addRule({
  type: 'damage',              // 留空表示任意 type
  contentPattern: '^0$',       // 留空表示任意 content
  action: 'replace',           // 'drop' 或 'replace'
  replacement: '999999',
});

AF.mmo.addRule({ type: 'debuff', action: 'drop' });
AF.mmo.clearRules();
```

规则按添加顺序匹配，命中第一条即停止。`replace` 只改 `hatParam.content`；`drop` 让 `dispatchNewMessageWithParams` 返回 `false`。

如果扩展的 `broadcastMsg` 参数大小写不同，`AF.mmo.send()` 会先试 `{type,content}` 再试 `{TYPE,CONTENT}`；仍未找到发送方法时，会退回 `CCWMMO_broadcastMsg` 原语。

## 6. 网络包观察与 WebSocket 注入

```js
AF.net.last(30);                 // 最近 30 条 fetch/XHR/WS 记录
AF.net.entries;                  // 完整内存缓冲（最多 180 条）
AF.net.lastWSIn;                 // 最后一条入站 WS 文本
AF.net.lastWSOut;
AF.net.sendSocket('{"type":"ready"}', 0); // 向第 1 个 OPEN 连接发送文本
```

WebSocket 通过继承原生构造器进行原地包装，保留 `instanceof` 关系；`send` 调用会被记录。抓包只读取响应副本，不修改 fetch/XHR 的返回内容。

## 7. 控制台镜像与页面执行

```js
AF.console.log('hello from forge');
AF.console.eval('document.title');
AF.console.eval('(async () => (await fetch("/api/state")).json())()');
```

页面本身打印的 `console.log/info/warn/error/debug` 也会进入面板底部的日志。

## 8. 用 DSH 工具接上运行中的页面

浏览器需以 `--remote-debugging-port=9222` 启动。然后在 DSH 会话中：

```json
{"action":"list","port":9222}
{"action":"evaluate","port":9222,"urlFilter":"ccw.site","expression":"window.__ARENA_FORGE__.vm.variables()"}
{"action":"script","port":9222,"urlFilter":"ccw.site","scriptPath":"./probe.js"}
```

CLI 也可以直接 curl 调试端口，但工具会自动处理 WebSocket 握手、超时与异常。

## 9. 自定义钩子

```js
// 包装实例/原型方法，restoreAll 时自动还原
AF.hookMethod(XMLHttpRequest.prototype, 'open', original => function (method, url) {
  console.log('XHR open', method, url);
  return original.apply(this, arguments);
});

// 只改一个数据属性，也支持还原
const restore = AF.patchValue(SomeObject, 'someKey', 123);
restore();
```

## 10. 常见排查

- **VM 没捕获**：调用 `AF.vm.capture()`；确认页面不是静态截图页，且游戏已启动运行。
- **变量写不进**：确认 `AF.vm.variables()` 中有该变量；同名变量可能属于不同角色，指定 `targetName` 或先读后写。
- **MMO 没就绪**：先让页面进入联机房间；扩展注册后会自动挂钩，也可点面板「重新捕获」。
- **连点无反应**：游戏可能检查 `isTrusted` 或使用指针锁；改用游戏自己的输入接口或协议消息。
- **时间倍率无效**：游戏可能使用服务端时间、`setTimeout` 或帧计数；本脚本只改三个本地时钟源。
- **CSP 仍然生效**：HTTP 响应头里的 CSP 不是 meta，前端脚本无法移除；本模块只处理动态注入的 meta。
