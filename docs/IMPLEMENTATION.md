# 语音输入插件实现与复用执行文档

本文档记录当前 `@local/voice-input` 的完整实现方式、配置、验证步骤和复用方法。复用可以分为两种场景：

- 在 DeepSeek Harness 的其他 profile 或其他 DSH 插件中复用；
- 把这套“浏览器采集 + 本地 Qwen3-ASR + 增量转写 + 输入框替换”方案移植到其他应用。

## 1. 目标能力

1. 在消息输入框中用语音输入文字。
2. 使用本机 Qwen3-ASR-1.7B 模型，有 GPU 时自动使用 CUDA，无 GPU 时退回 CPU。
3. 快捷键开始/停止录音，快捷键默认为 `Alt+Shift+V`，并显示输入框麦克风按钮。
4. 录音过程中边说话边转写，实时结果直接写入输入框；后续上下文变化时替换已显示的文字。
5. 停止录音时只转写尚未完成的尾部，不重新转写已经提交的语音段。
6. 最终写入模型上下文时附带语音转文字说明，提示可能存在同音字或识别错误。
7. 取消或失败时清理本次实时插入的文字，不破坏用户原有草稿和引用 chip。

## 2. 文件结构

```text
plugins/voice-input/
  package.json              # bundle 清单、client entry、engines.dsh
  cordis.patch.yml          # Host 插件行和默认配置
  index.js                  # Host apply：创建 worker、注册路由
  src/
    config.js               # 配置默认值、校验、shortcut 解析
    wav.js                  # 16kHz 单声道 PCM16 WAV 校验
    worker.js               # Node 管理 Python worker 生命周期和队列
    routes.js               # 认证 HTTP 路由：config / transcribe
  python/
    pyproject.toml          # Python worker 包（hatchling / pytest / ruff 配置）
    src/dsh_voice_input_worker/
      protocol.py           # JSON-lines 协议校验和消息构造
      worker.py             # 参数解析、模型加载、推理循环
      __main__.py           # python -m dsh_voice_input_worker 入口
    tests/                  # 不加载模型的协议和参数测试
  client.js                 # 浏览器端：快捷键、录音、VAD、实时转写、输入框替换
  scripts/setup.sh          # 创建 venv、安装 PyTorch/qwen-asr/worker 包、下载模型
  locale/{en,zh}.json       # 插件管理器展示元数据
  icon.svg                  # 插件图标
  README.md                 # 使用说明
  docs/IMPLEMENTATION.md    # 本执行文档
  docs/MODEL_DEPLOYMENT.md  # 模型和运行时部署指南
```

## 3. 整体数据流

```text
浏览器输入框
  ├─ Alt+Shift+V / 麦克风按钮
  │    └─ shortcuts.observeFixedInput 匹配固定快捷键
  ├─ Web Audio 采集 PCM，线性重采样到 16kHz
  ├─ 每 250ms 做 VAD 分段检查
  │    ├─ 静音 >= segmentSilenceMs 或段长 >= maxSegmentSeconds
  │    │    └─ POST /api/voice-input.transcribe { audioBase64, partial: true }
  │    │         └─ 提交该段文本到 committedText
  │    └─ 每 streamingIntervalMs
  │         └─ POST /api/voice-input.transcribe { audioBase64, partial: true }
  │              └─ 返回当前未提交段的重新解码结果
  ├─ 用 committedText + 当前段预览替换输入框里的实时区域
  └─ 停止录音
       ├─ 只切出 segmentStart..total 的尾部 WAV
       ├─ POST /api/voice-input.transcribe { audioBase64 }  // 最终尾部
       └─ 替换实时区域为 annotation + 最终文本

Host
  ├─ GET  /api/voice-input.config     （认证）
  ├─ POST /api/voice-input.transcribe （认证）
  ├─ 校验 WAV/大小/base64
  └─ VoiceWorker（串行队列、懒加载、超时、空闲回收）
       └─ stdin/stdout JSON lines ↔ python -m dsh_voice_input_worker
            └─ Qwen3ASRModel (transformers 后端，cuda:0 或 cpu)
```

## 4. Host 实现要点

### 4.1 插件入口

`index.js` 的职责只有三件事：

1. 用 `resolveConfig(rawConfig)` 校验配置。
2. 创建 `VoiceWorker`，并用 `ctx.effect` 在插件卸载时调用 `worker.dispose()`。
3. 在 `ctx.inject(['webServer'], ...)` 中注册认证路由。

插件通过 `package.json` 的 `dsh.bundle.patch` 产生一个 Host 行：

```yaml
- insert:
    - id: voice-input
      name: '@local/voice-input'
      config:
        dataDir: !!js dshHomePath('voice-input')
        device: auto
        dtype: auto
        language: auto
        shortcut:
          code: KeyV
          modifiers: [alt, shift]
        annotation: '【语音转文字，可能存在同音字或识别错误，请结合上下文理解用户意图】'
```

### 4.2 路由和接口

路由都要求 `auth: 'required'`，不走匿名访问。

`GET /api/voice-input.config`

返回当前配置和运行中的 worker 信息：

```json
{
  "shortcut": { "code": "KeyV", "modifiers": ["alt", "shift"] },
  "annotation": "【语音转文字，可能存在同音字或识别错误，请结合上下文理解用户意图】",
  "language": "auto",
  "maxAudioBytes": 4194304,
  "maxDurationSeconds": 120,
  "streaming": true,
  "streamingIntervalMs": 600,
  "segmentSilenceMs": 450,
  "maxSegmentSeconds": 8,
  "vadThreshold": 0.01,
  "worker": {
    "type": "ready",
    "device": "cuda:0",
    "dtype": "bf16",
    "loadMs": 2207
  }
}
```

`worker` 在首次请求加载模型后才有值；它可用于确认当前实际使用的是 GPU 还是 CPU。

`POST /api/voice-input.transcribe`

请求体：

```json
{
  "audioBase64": "<16kHz 单声道 PCM16 WAV 的 base64>",
  "partial": true
}
```

- `partial` 是可选布尔值。实时预览和分段提交使用 `partial: true`；最终尾部请求省略它。
- 路由会校验 base64 是否为规范编码、是否超过 `maxAudioBytes`、WAV 是否为 16kHz 单声道 PCM16、时长是否超过 `maxDurationSeconds`。
- 响应：

```json
{
  "text": "识别文本",
  "language": "Chinese",
  "audioSeconds": 5,
  "inferenceSeconds": 0.42,
  "annotation": "【语音转文字，可能存在同音字或识别错误，请结合上下文理解用户意图】"
}
```

- 客户端断开时通过 AbortController 取消正在执行的推理。
- 非 `partial` 请求会记录一条 Host 日志。

### 4.3 Python worker 协议

`python -m dsh_voice_input_worker` 启动时：

1. 把原始 stdout 复制到 `protocol` 文件对象。
2. 把 fd 1 重定向到 stderr，避免模型库日志污染协议输出。
3. 解析 `--model`、`--device`、`--dtype`、`--language`、`--threads`、`--max-new-tokens`。
4. 根据 `device: auto` 选择 `cuda:0` 或 `cpu`；`dtype: auto` 选择 `bf16`（CPU/CUDA）。
5. 加载 `Qwen3ASRModel.from_pretrained(...)` 后输出：

```json
{"type":"ready","device":"cuda:0","dtype":"bf16","loadMs":2207}
```

之后逐行读取 stdin：

```json
{"id":1,"audioBase64":"..."}
```

并逐行输出：

```json
{"id":1,"ok":true,"text":"...","language":"Chinese","audioSeconds":5,"inferenceSeconds":0.42}
```

或：

```json
{"id":1,"ok":false,"error":"RuntimeError: ..."}
```

### 4.4 Node worker 管理

`src/worker.js` 负责：

- 懒加载：只有第一次转写请求才启动 Python 进程。
- 串行队列：同一时间只处理一个转写请求，后续请求排队。
- 启动超时、单次请求超时、空闲回收。
- 异常退出时把 stderr 尾部作为诊断返回。
- 取消活动请求时终止 worker，让下一个请求重新启动。
- 插件卸载时终止 worker 并拒绝所有未完成请求。
- 暴露 `info()` 返回 ready 信息，供配置路由查询设备状态。

## 5. 浏览器端实现要点

### 5.1 客户端入口

`client.js` 通过 `window.__ModuleLoader__.load` 注册工厂：

```js
return {
  inject: ['slots', 'locale'],
  async apply(ctx) {
    // 注册字典、读取配置、注册快捷键、注册 slot
  },
}
```

`package.json` 的 `dsh.client` 声明：

```json
{
  "platform": "web",
  "immediately": true,
  "inject": [
    "@deepseek-ai/dsh-client-ui-conversation",
    "@deepseek-ai/dsh-client-locale",
    "@deepseek-ai/dsh-client-shortcuts"
  ]
}
```

### 5.2 快捷键

- 使用 `ctx.shortcuts.registerFixed` 把快捷键加入只读快捷键表。
- 使用 `ctx.shortcuts.observeFixedInput` 监听物理按键。
- 匹配 `gesture.code` 和四个修饰键；忽略 `repeat`、`composing`、`defaultPrevented` 和打开的 modal。
- `input.consume()` 阻止浏览器默认行为，避免在输入框里插入多余字符。
- 快捷键默认 `Alt+Shift+V`；避免使用 `Alt+Space`，它会被部分桌面环境的窗口菜单占用。

### 5.3 音频采集与重采样

`Recording` 类：

- 通过 `navigator.mediaDevices.getUserMedia` 获取麦克风。
- 使用 `AudioContext` + `ScriptProcessorNode` 持续读取 PCM；`silent` GainNode 用于接入 destination 但不产生回声。
- 用 `StreamResampler` 做线性插值重采样到 16kHz。
- 保留 PCM 块和每块起始采样偏移，支持按采样区间切 WAV：`sliceWave(start, end)`。
- 同时保留 `MediaRecorder` 用于 `streaming: false` 时的一次性整段转写回退路径。
- `stopSegments()` 停止采集但保留 PCM，等最终尾部取出后再 `clearPcm()`。
- `dispose()` 关闭麦克风、断开节点、关闭 AudioContext。

### 5.4 VAD 与分段

浏览器端每 250ms 检查一次新增 PCM：

- 每帧 320 个采样（20ms），计算 RMS。
- `rms >= vadThreshold` 视为语音，记录 `lastSpeechEnd` 并清零静音计数。
- 静音累计达到 `segmentSilenceMs`，或未提交段长度达到 `maxSegmentSeconds` 时，提交一个分段。
- 静音提交的切点使用 `lastSpeechEnd`，避免把停顿后的新语音截断；超长提交使用当前末尾。
- 提交分段会调用一次模型，结果追加到 `committedText`，然后推进 `segmentStart`。
- 未提交段每隔 `streamingIntervalMs` 重新转写一次，返回当前整段的最新假设。

### 5.5 输入框实时替换

关键设计：**不把实时文本永久追加，而是维护一个可替换区间。**

录音开始时：

```js
const insertion = inputActions.captureInsertion()
const region = {
  start: insertion.start,
  revision: insertion.draftRev,
  text: '',
  started: false,
}
```

每次实时文本更新：

1. 用 `inputActions.captureInsertion()` 和 `region.revision` 比较当前草稿 revision。
2. 如果 revision 不匹配，说明用户修改了草稿，停止直接写输入框，回退到上方字幕。
3. 如果光标已移动到实时区域末尾之外，停止写输入框，回退到上方字幕，避免抢焦点。
4. 用 `inputActions.insertText(nextText, { start, end, draftRev })` 替换当前实时区域。
5. 成功后用新的 `captureInsertion().draftRev` 更新 `region.revision`。

停止录音时：

1. 只取 `segmentStart..capturedSamples` 的尾部 WAV。
2. 追加尾部识别结果到 `committedText`。
3. 用 `annotation + 最终文本` 替换实时区域；如果没有实时区域，则按原始 insertion span 插入。
4. 如果草稿已被用户修改导致替换失败，保留最终文本并显示“插入文字”按钮。

取消、录音失败或转写失败时调用 `removeDraftRegion()` 删除本次实时文本，恢复用户原草稿。只替换本次录音插入的纯文本范围，不碰用户原有文本和引用 chip。

### 5.6 字幕回退

注册 `conversation.input.overlay` 的 `LiveCaption` 组件：

- 实时区域无法写入输入框时，把当前文本显示在输入框上方。
- 使用 `React.useSyncExternalStore` 订阅按 session 分开的 live store。
- 正常直接写入输入框时 live store 为空，不显示重复字幕。

### 5.7 生命周期和资源清理

- 组件卸载、Session 切换、页面隐藏、窗口失焦、Escape 会取消当前录音或转写。
- 录音最大时长由 `maxDurationSeconds` 控制，到期自动停止。
- 插件卸载时 Host 的 `worker.dispose()` 终止 Python 子进程。
- 取消时 abort fetch，Host 会关闭连接并取消活动推理。

## 6. 标注模型可见性

最终插入草稿的内容是：

```text
【语音转文字，可能存在同音字或识别错误，请结合上下文理解用户意图】
<最终转写文本>
```

`annotation` 在 Host 配置中定义，也通过 transcribe 响应返回；客户端最终使用配置里的 `annotation`。标注作为普通用户消息文本进入 Session 日志，因此满足“模型看到的内容可从 Session 日志重建”。把 `annotation` 设为空字符串即可关闭标注。

## 7. 配置表

| 字段 | 默认值 | 说明 |
|---|---|---|
| `dataDir` | `$DSH_HOME/voice-input` | 运行时根目录 |
| `python` | `dataDir/venv/bin/python`（Windows 为 `Scripts/python.exe`） | Python 解释器 |
| `model` | `dataDir/model` | 本地模型目录或 Hugging Face repo id |
| `device` | `auto` | `auto`、`cpu`、`mps`、`cuda[:N]` |
| `dtype` | `auto` | `auto`、`bf16`、`fp16`、`fp32` |
| `language` | `auto` | `auto` 或 Qwen3-ASR 语言名，如 `Chinese` |
| `shortcut` | `{ code: KeyV, modifiers: [alt, shift] }` | 固定快捷键 |
| `annotation` | 中文语音转文字说明 | 最终插入的标注前缀，空字符串关闭 |
| `threads` | `0` | CPU 线程数，0 使用 PyTorch 默认 |
| `maxNewTokens` | `512` | 单次生成最大 token |
| `maxAudioBytes` | `4194304` | 单个 WAV 最大字节数 |
| `maxDurationSeconds` | `120` | 最大录音时长 |
| `streaming` | `true` | 是否启用实时分段转写 |
| `streamingIntervalMs` | `600` | 实时预览间隔 |
| `segmentSilenceMs` | `450` | 静音提交阈值 |
| `maxSegmentSeconds` | `8` | 未提交段强制提交阈值 |
| `vadThreshold` | `0.01` | RMS 语音阈值 |
| `idleTimeoutMs` | `1800000` | worker 空闲回收时间，0 不回收 |
| `startupTimeoutMs` | `300000` | 首次模型加载超时 |
| `requestTimeoutMs` | `300000` | 单次转写超时 |
| `hfEndpoint` | 空 | 传给 worker 的 `HF_ENDPOINT` |

## 8. 环境准备

在运行 DSH 的机器上执行：

```sh
bash plugins/voice-input/scripts/setup.sh
```

脚本行为：

1. 在 `$DSH_HOME/voice-input/venv` 创建 Python 3.12 环境。
2. 若检测到 GPU（`nvidia-smi -L` 成功，或存在 `/dev/nvidia0` / `/dev/dxg`），安装 `cu128` 版 PyTorch；否则安装 CPU 版。
3. 安装 `qwen-asr`。
4. 以 editable 模式安装 `python/` 下的 `dsh-voice-input-worker` 包。
5. 下载 `Qwen/Qwen3-ASR-1.7B` 到 `$DSH_HOME/voice-input/model`。

常用环境变量：

- `HF_ENDPOINT=https://hf-mirror.com`：模型下载加速。
- `UV_DEFAULT_INDEX=https://mirrors.aliyun.com/pypi/simple/`：PyPI 安装加速。
- `VOICE_INPUT_TORCH_INDEX=https://download.pytorch.org/whl/cu128`：沙箱隐藏 GPU 时强制安装 CUDA PyTorch。
- `VOICE_INPUT_MODEL_REPO=Qwen/Qwen3-ASR-1.7B`：替换模型仓库。

如果 Hugging Face 下载卡住，可用 ModelScope 单独下载：

```sh
pip install -U modelscope
modelscope download --model Qwen/Qwen3-ASR-1.7B --local_dir "$DSH_HOME/voice-input/model"
```

当前验证环境：

- Python 3.12
- `torch 2.7.1+cu128`、`torchaudio 2.7.1+cu128`
- `qwen-asr 0.0.6`、`transformers 4.57.6`
- NVIDIA GeForce RTX 4060 Laptop GPU（8 GB 显存）
- 运行时目录约 7.2 GB（venv）+ 4.4 GB（模型）

Python 包测试：

```sh
PYTHON="${DSH_HOME:-$HOME/.dsh}/voice-input/venv/bin/python"
"$PYTHON" -m pytest -q plugins/voice-input/python/tests
```

完整的模型部署、离线部署和故障排查见 [MODEL_DEPLOYMENT.md](MODEL_DEPLOYMENT.md)。

## 9. 验证步骤

### 9.1 检查运行时

```sh
"${DSH_HOME:-$HOME/.dsh}/voice-input/venv/bin/python" -c "import torch; print(torch.__version__, torch.version.cuda, torch.cuda.is_available())"
```

在 GPU 可用环境中应输出 CUDA 版本并返回 `True`。

### 9.2 检查插件激活

通过 DSH 插件管理器安装目录：

```text
Plugins > Add plugin > /path/to/deepseek-harness/plugins/voice-input
```

或当前环境中已安装 `@local/voice-input`。修改文件后用 `plugin_manager` 对 `include:voice-input` 执行一次 enabled 重载。

### 9.3 检查路由

先用 Web 登录 token 换取认证 cookie，再请求：

```sh
curl -s -b cookies.txt http://127.0.0.1:3080/api/voice-input.config
```

发送一段已有的 16kHz 单声道 WAV：

```sh
python3 - <<'PY' > request.json
import base64
print('{"audioBase64":"' + base64.b64encode(open("sample.wav","rb").read()).decode() + '"}')
PY
curl -s -b cookies.txt -X POST -H 'content-type: application/json' \
  --data-binary @request.json http://127.0.0.1:3080/api/voice-input.transcribe
```

然后重新请求 config，确认 `worker.device` 为 `cuda:0`（GPU 环境）或 `cpu`。

### 9.4 检查 UI

1. 打开 Web 输入框，确认工具栏出现麦克风按钮。
2. 按 `Alt+Shift+V`，确认进入录音状态，输入框出现实时文字。
3. 等待文字随上下文更新，确认已显示的字符可以被替换而不是不断追加。
4. 再按 `Alt+Shift+V` 停止，确认草稿变成 `annotation + 最终文本`。
5. 再次录音并按 Escape，确认实时文字从输入框清除。
6. 在已有文本末尾录音，确认原有文本保持不变。
7. 打开 Keyboard shortcuts，确认“语音输入 / Alt+Shift+V”行存在。

当前实现的已知验证结果：

- GPU 热态下 5 秒音频推理约 0.4–0.6 秒；首次冷启动（PyTorch/CUDA/模型加载）约 10–30 秒，取决于 CUDA 初始化和磁盘缓存状态。
- 实时输入框测试中可见 `这是。` → `这是一个测试。` → `这是一个测试。说话人日志。` 的替换过程。
- 约 11 秒连续录音会在分段提交后只转写尾部，最终草稿由提交段和尾部拼接。

## 10. 在 DSH 中复用

1. 复制 `plugins/voice-input` 到目标 workspace 的 `plugins/<name>`，修改 `package.json` 的包名、`icon.svg`、`locale` 文案。
2. 修改 `cordis.patch.yml` 的行 id 和配置；至少设置 `dataDir`、`shortcut`、`annotation`。
3. 如果只是复用同一功能，可直接安装 bundle 目录；如果要在同一 profile 中并存两份，必须使用不同插件 id、包名、路由前缀（`/api/voice-input.*`）和 slot id，避免全局快捷键和 reactor 冲突。
4. 客户端复用依赖的 DSH 客户端包主要是：
   - `@deepseek-ai/dsh-client-ui-conversation`（`conversation.input.activity`、`conversation.input.overlay` 与 `InputActions`）
   - `@deepseek-ai/dsh-client-shortcuts`（固定快捷键和按键事件）
   - `@deepseek-ai/dsh-client-locale`（字典）
5. `inputActions.insertText(text, span)` 的关键约束：`span` 使用编辑器 detect 坐标且 `draftRev` 必须等于当前草稿 revision；实时区域必须保存最近一次成功写入后的 revision。

## 11. 移植到非 DSH 应用

可直接复用：

- `python/src/dsh_voice_input_worker/` 的 JSON-lines 协议和启动参数。
- `src/worker.js` 的懒加载、串行队列、超时、取消和空闲回收逻辑。
- `client.js` 中的 `StreamResampler`、`Recording` PCM 采集、VAD 分段、`joinText`、输入框替换逻辑。
- `scripts/setup.sh` 的 venv/模型准备步骤。

需要替换：

- DSH 的认证 WebServer 路由改为目标应用的 HTTP/WebSocket 服务；保留认证和 WAV 校验。
- DSH 的 `client.js` 模块加载、slot 注册、locale 注册改为目标前端框架的组件和状态管理。
- DSH 的快捷键系统和 `InputActions.captureInsertion/insertText` 改为目标编辑器的“获取选择范围/替换范围”API。

移植时保持以下接口约定即可：

```text
replaceRange(start, end, text, revision) -> success
captureSelection() -> { start, end, revision }
```

每次实时更新只在 revision 与保存值一致且选区仍位于实时区域末尾时替换；否则回退为只读字幕，停止时再尝试替换为最终文本。

## 12. 限制与注意事项

- 当前不是 token 级原生流式：浏览器按静音/最大段长提交分段，未提交段周期性重新解码；已经提交的分段不会随更晚的上下文再改。真正 token 级回滚需要 Qwen3-ASR 的 vLLM 后端；vLLM 0.14 需要 `torch 2.9.1+cu128`，在 8GB 显存上需要额外验证显存占用和依赖升级风险。
- `ScriptProcessorNode` 目前仍可用，但 Chrome 会输出弃用警告；浏览器全面移除前可迁移到 `AudioWorkletNode`。
- 实时预览依赖模型服务可用。首次加载模型时，预览会等待模型加载完成；可在开始录音前先发送一次请求预热 worker。
- 标注是普通消息文本的一部分，会显示在草稿和聊天记录中；如果希望用户看不到标注，需要额外的草稿展示层或系统侧注入机制。
- 8GB 显存上 transformers 后端可加载 Qwen3-ASR-1.7B；不要同时启动多个 worker 或并行加载多份模型。
- `Alt+Shift+V` 仍可能被某些输入法或桌面环境占用；所有快捷键都可通过 `shortcut` 配置修改，也可以使用输入框麦克风按钮。
