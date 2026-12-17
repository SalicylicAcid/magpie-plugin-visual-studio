# Visual Studio BYOK 文件格式与桥接约定

本文记录本插件依赖的 Visual Studio 2026（18.x）GitHub Copilot BYOK 格式，以及插件自己写出的
中间文件。字段来自本机 Visual Studio 18.11 写出的
`%LOCALAPPDATA%\Microsoft\VisualStudio\Copilot\BringYourOwnModel\ConfiguredBringYourOwnModel_v2.json`、
`Microsoft.VisualStudio.Copilot.Core.dll` 中的序列化字段，以及参考实现
[xiaoqishitou/vs-copilot-byok](https://github.com/xiaoqishitou/vs-copilot-byok)（MIT）。

## 1. Visual Studio 的目标文件

路径：`%LOCALAPPDATA%\Microsoft\VisualStudio\Copilot\BringYourOwnModel\ConfiguredBringYourOwnModel_v2.json`

- 编码：UTF-8（无 BOM），缩进 2 空格；
- 顶层：JSON **数组**，每个元素是一个 provider 配置；
- Visual Studio 在启动时读取它，运行期间不保证热加载；插件写完后需要重启 Visual Studio 才看得到。

### 1.1 Provider 条目

```json
{
  "SchemaVersion": 5,
  "Name": "openai-compatible",
  "ReferenceId": "8115918168ec48fcb18e787bf48c7038",
  "UserConfigurationId": "magpie",
  "IsApiKeyAvailable": true,
  "Models": [],
  "Endpoint": 11,
  "IsEnabled": true,
  "CustomURL": "http://127.0.0.1:3425/v1"
}
```

| 字段 | 含义 |
| --- | --- |
| `SchemaVersion` | 当前 BYOK 结构版本，固定 `5` |
| `Name` | provider 类型；自定义 OpenAI 兼容端点固定 `"openai-compatible"` |
| `ReferenceId` | provider 实例的稳定标识；本插件首次写入时生成 32 位十六进制串并写入 `bridge.json`，此后不变 |
| `UserConfigurationId` | 用户配置标识；Magpie 的 provider 固定写 `"magpie"`，用来识别「这是我们写的」；断开后保留的 provider 写 `""` |
| `IsApiKeyAvailable` | Visual Studio 是否认为已有凭证；Magpie 网关对 loopback 免 Key，写 `true` |
| `Models` | 模型条目数组，见下 |
| `Endpoint` | 自定义端点枚举值，`11` |
| `IsEnabled` | 是否启用，同步期间写 `true` |
| `CustomURL` | OpenAI 兼容 API 的 base URL，例如 `http://127.0.0.1:3425/v1` |

### 1.2 模型条目

```json
{
  "Id": "auto/glm-5.4",
  "DisplayName": "auto/glm-5.4",
  "IsToolCallingEnabled": true,
  "IsVisionEnabled": false,
  "MaxInputTokens": 100000,
  "MaxOutputTokens": 8192,
  "ProviderName": "openai-compatible",
  "IsCustom": false,
  "IsSelected": true,
  "CustomURL": "http://127.0.0.1:3425/v1",
  "WireApi": "Completions"
}
```

| 字段 | 来源 / 规则 |
| --- | --- |
| `Id` | Magpie 模型 id，原样写入；重复 id 只保留第一个 |
| `DisplayName` | 与 `Id` 相同，模型下拉里显示为「`<Id> (Custom Endpoint)`」 |
| `IsToolCallingEnabled` | 固定 `true` |
| `IsVisionEnabled` | Magpie 模型元数据的 `images` |
| `MaxInputTokens` | 模型 `context`，缺失时默认 `131072` |
| `MaxOutputTokens` | 模型 `output`，缺失时默认 `8192`；大于 `MaxInputTokens` 时钳到 `MaxInputTokens` |
| `ProviderName` | 固定 `"openai-compatible"` |
| `IsCustom` | 固定 `false` |
| `IsSelected` | 新模型为 `true`；已存在的模型沿用 Visual Studio 里当前的勾选状态 |
| `CustomURL` | 与 provider 的 `CustomURL` 相同 |
| `WireApi` | 固定 `"Completions"`（`/chat/completions`） |

### 1.3 URL 语义

Visual Studio 的 `OpenAI.dll` 使用 .NET OpenAI SDK，会把 `/chat/completions`、`/models`
追加到传入的 base URL 后面（SDK 默认 base URL 为 `https://api.openai.com/v1`）。

因此 `CustomURL` 应该是 Magpie 网关的 **`/v1` 基址**：
`gateway.v1`，例如 `http://127.0.0.1:3425/v1`。
Magpie 网关同时也在根路径提供 `/chat/completions` 与 `/models` 兼容路由，但按 OpenAI SDK 的约定写 `/v1` 更稳妥。

注意：Magpie 网关若开了远程访问（LAN）或用户自己配置了 caller key，BYOK 文件里没有存放 API Key 的字段，
本插件也不写密钥；在 `127.0.0.1` 上 Magpie 对本机请求直接放行。

## 2. Magpie agent 状态文件（`state.json`）

路径：`~/.config/magpie/vs-copilot-byok/state.json`（由 `vs-copilot.agent.js` 的 `agent.config` 声明，Magpie 负责写入与清理）。

接入时 Magpie 调用 `connect()` 并把结果按顶层键写进去，同时写入 `model: "magpie/<id>"`：

```json
{
  "byok": {
    "version": 1,
    "providerName": "openai-compatible",
    "userConfigurationId": "magpie",
    "schemaVersion": 5,
    "endpoint": 11,
    "wireApi": "Completions",
    "customURL": "http://127.0.0.1:3425/v1",
    "selectedModel": "auto/glm-5.4",
    "models": [ /* 与 1.2 相同结构的模型条目 */ ]
  },
  "model": "magpie/auto/glm-5.4"
}
```

断开时 Magpie 会把 `byok`（以及它自己写入的 `model`）从文件中移除，文件回到 `{}` 或不存在。
`byok` 是 `connect()` 返回的唯一顶层键：Magpie 把每个顶层键当作一个整体做备份与恢复。

插件运行时会确保这个文件存在（空文件写 `{}`），因为 Magpie 通过 `agent.config` 指向的文件是否存在
来判断 agent 是否已安装、是否在 Agents 页显示。

## 3. 插件自己的桥接文件

都在 `~/.config/magpie/vs-copilot-byok/` 下，仅在接入期间存在，断开后删除。

### `bridge.json`

```json
{
  "version": 1,
  "referenceId": "8115918168ec48fcb18e787bf48c7038",
  "targetPath": "C:\\Users\\...\\ConfiguredBringYourOwnModel_v2.json",
  "modelCount": 163,
  "generatedIds": ["auto/deepseek-v4.1-flash", "auto/glm-5.4"],
  "connectedAt": "2026-12-17T06:00:00.000Z",
  "updatedAt": "2026-12-17T06:05:00.000Z"
}
```

- `referenceId`：写入 provider 的 `ReferenceId`，用于认出我们的 provider；
- `generatedIds`：上一次由 Magpie 生成的模型 id 集合。断开时只有**不在**这个集合里的模型才被视为
  「用户在 Visual Studio 里添加的」，从而被保留；
- 文件不存在时，如果目标文件里已有 `UserConfigurationId: "magpie"` 的条目（例如元数据丢失），
  插件会接管该条目并沿用它的 `ReferenceId`。

### `backup.json`

```json
{
  "version": 1,
  "existed": true,
  "content": "[\n  ...原始文件字节...\n]\n",
  "savedAt": "2026-12-17T06:00:00.000Z"
}
```

- 首次写入目标文件**之前**保存；`existed: false` 表示原文件不存在（还原时删除插件创建的文件）；
- `content` 是原始文本（非重新序列化），还原时逐字节写回；
- 如果 `bridge.json` 已存在但 `backup.json` 丢失，不会重新快照（此时目标文件可能已含我们的条目）。

## 4. 同步 / 还原算法

### 同步（`state.byok` 存在且合法）

1. 读取目标文件；合法则解析为 provider 数组（兼容单个对象）；文件不存在且 Visual Studio 数据目录存在时按空数组处理；
   解析失败则返回 `waiting`，不动文件；
2. 按 `UserConfigurationId === "magpie"`（或 `ReferenceId` 匹配元数据）找到我们的 provider；
3. `mergeModels(generated, existing.Models)`：
   - 生成的模型：已有同 `Id` 条目时沿用其 `IsSelected`；
   - 其他已有模型：视为用户自定义模型，原样追加；
4. `buildProvider()` 重写标准字段并保留 `base` 上的未知字段；替换原位置或追加到数组末尾；
5. 首次写入前写 `backup.json`；
6. 内容有变化才原子写入目标文件；更新 `bridge.json`（`updatedAt` 仅在真正变化时刷新）。

### 还原（`state.byok` 不存在）

1. 目标文件不存在：清理 `bridge.json` / `backup.json`，结束；
2. 目标文件损坏但备份里有原始文本：按备份写回；
3. 若 `backup.existed === true`，且当前文件去掉我们的 provider 后与备份内容等价、也没有用户新增模型：
   把 `backup.content` 原样写回；
4. 否则从当前文件里移除我们的 provider；若有用户新增模型，追加一个
   `UserConfigurationId: ""` 的 provider 保留这些模型（照常使用同一个网关地址）；
5. 若 `backup.existed === false` 且数组为空：删除目标文件；
6. 清理 `bridge.json` / `backup.json`。

### 原子性

- 所有写入都先写同目录临时文件再 `rename` 覆盖，Windows 上遇到 `EPERM/EACCES/EBUSY` 时短暂重试；
- `state.json` 或目标文件读到非法 JSON 时只返回 `waiting`，不会用空数组覆盖；
- 每个文件变化都会触发一次幂等对账，`unchanged` 时不产生写入。

## 5. 思考强度（reasoning effort）

Visual Studio 的 BYOK 条目没有思考强度字段，所以思考强度完全由 Magpie 网关侧处理：

- `vs-copilot.agent.js` 声明 `effort: true`：Magpie Agents 页会为该 agent 行增加 `effort` 字段，
  选项来自当前模型列表的 `efforts`（默认项表示不干预）；
- 选择的值经 `provider.SetAgentEffort("vs-copilot", level)` 写入
  `~/.config/magpie/settings.json` 的 `agentEfforts.vs-copilot`；
- Magpie 网关处理请求时以 `agentOf(r)` 作为 agent id：`callerOf(r).agent` → `provider.AgentEffort(agent)`。
  VS 的请求由 OpenAI .NET SDK 发出，User-Agent 以 `OpenAI/` 开头，默认会被归为 `OpenAI`；
  agent 插件声明 `ua: ["openai"]` 后，`usage.AgentOf()` 会先匹配到已知 agent 的 UA 前缀，
  返回 `vs-copilot`，思考强度才会命中；
- 对 `provider` 认为会推理（`Thinks`）的模型，网关用该级别覆盖/补上 `reasoning_effort`
  （Responses 的 `reasoning.effort`、Anthropic 的 thinking 等由网关按协议转换）；非推理模型不加。

手工写入 `settings.json` 的等价配置：

```json
{ "agentEfforts": { "vs-copilot": "high" } }
```

合法级别：`none`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`（由网关按模型实际支持的级别适配）。

### 5.1 档位适配与默认值

- **选项并集**：Agents 页下拉框由 `pickedEfforts(vs-copilot)` 生成——遍历该 agent 可见模型目录的
  `efforts`，取 `provider.MemberEfforts`（`none`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`）的交集；
  若模型目录没有任何档位但存在推理模型，则回退为 `low` / `medium` / `high`；第一项 `""` 表示默认。
- **按模型就近适配**：网关在 `agentPick != ""`、请求自身没带 effort、且 `p.Thinks(model)` 时，执行
  `withModelEffort(from, body, model, fitLevel(agentPick, p.Efforts(model)), p.Efforts(model))`：
  - `fitEffort` → `catalog.NearestEffort(want, levels)`：在模型自己的档位里取与目标档位最接近的一个，
    档位顺序为 `EffortRank = [none, minimal, low, medium, high, xhigh, max, ultra]`（`ultra` 先归一为 `max`），
    距离相同优先取更高档；
  - 模型档位列表为空（未知）时：原样使用所选档位，另外 `fitLevel` 把 `xhigh` 降为 `high`；
  - 路由组还会用 `groupLevels` 通过 `withinLevels` 再约束一次；
  - 上游若以 400 拒绝并列出接受的档位（`effortRefused`），网关在 `effort_clamp.go` 中记录该模型
    真正接受的档位，改用最近档位重试一次。
- **非推理模型**：`Thinks` 为 false 时不注入 effort。
- **默认（未设置 `agentEfforts.vs-copilot`）**：`agentPick == ""`，网关不添加也不改写请求中的
  `reasoning_effort`（Responses 的 `reasoning.effort`、Anthropic 的 thinking 均保持请求原样）；
  VS 的 OpenAI .NET SDK 不发送该字段，所以由上游模型/供应商的默认推理强度决定。
- **组成员固定档位**：Magpie 路由组的成员可写成 `provider/model:level`，该成员被选中时其固定档位
  优先于 agent 级 `agentPick`（`fixed := cmp.Or(c.effort, ...)`）；需要为单个模型精确指定档位时可用这种方式，
  在 VS 里选择对应的组 id 即可。
