# 模型与运行时部署指南

本文档说明如何在运行 DeepSeek Harness 的机器上部署本插件所需的 Qwen3-ASR-1.7B 推理环境。插件本身只包含 Node 侧代码和浏览器侧代码；真正的语音识别由独立 Python 进程完成。

## 1. 部署组成

部署需要在 DSH Host 机器上准备三部分：

1. **Python 虚拟环境**：默认位于 `$DSH_HOME/voice-input/venv`。
2. **Python worker 包**：仓库中的 `python/` 目录，以 editable 模式安装到虚拟环境。
3. **Qwen3-ASR-1.7B 模型文件**：默认位于 `$DSH_HOME/voice-input/model`。

插件通过以下命令启动 worker：

```sh
"$DSH_HOME/voice-input/venv/bin/python" -m dsh_voice_input_worker \
  --model "$DSH_HOME/voice-input/model" \
  --device auto --dtype auto --language auto \
  --threads 0 --max-new-tokens 512
```

## 2. 硬件与软件要求

### 2.1 已验证环境

- Linux / WSL
- Python 3.12
- `torch 2.7.1+cu128`
- `torchaudio 2.7.1+cu128`
- `qwen-asr 0.0.6`
- `transformers 4.57.6`
- NVIDIA GeForce RTX 4060 Laptop GPU，8 GB 显存

实测结果：

- 运行时目录约 7.2 GB，模型目录约 4.4 GB，至少预留 12 GB 磁盘空间。
- GPU 热态下 5 秒音频推理约 0.4–0.6 秒。
- 首次冷启动（CUDA 初始化 + 模型加载）约 10–30 秒。
- CPU 模式使用 AVX-512 BF16 时也可以识别，但明显慢于 GPU。

### 2.2 硬件建议

- GPU：建议 NVIDIA 显卡，8 GB 显存可加载 1.7B 模型；同一时间只运行一个 worker。
- CPU：可以运行，但长录音和实时预览延迟会升高；可通过降低 `streamingIntervalMs` 触发频率或关闭 `streaming` 减少负载。
- 内存：建议至少 16 GB 系统内存。
- 浏览器：需要 HTTPS 或 `localhost` / `127.0.0.1` 才能使用麦克风 API。

## 3. 一键部署（推荐）

在仓库根目录运行：

```sh
bash scripts/setup.sh
```

如果插件位于 DSH workspace 的 `plugins/voice-input`，命令是：

```sh
bash plugins/voice-input/scripts/setup.sh
```

脚本执行以下步骤：

1. 在 `$DSH_HOME/voice-input/venv` 创建 Python 3.12 虚拟环境。
2. 检测 GPU：
   - `nvidia-smi -L` 成功；
   - 或存在 `/dev/nvidia0` / `/dev/dxg`；
   - 满足任一条件时，从 `https://download.pytorch.org/whl/cu128` 安装 CUDA PyTorch；
   - 否则从 CPU PyTorch index 安装。
3. 安装 `qwen-asr`。
4. 以 editable 模式安装 `python/` 下的 `dsh-voice-input-worker`。
5. 若 `$DSH_HOME/voice-input/model/config.json` 不存在，下载 `Qwen/Qwen3-ASR-1.7B`。

常用环境变量：

```sh
# Hugging Face 访问慢时使用镜像
HF_ENDPOINT=https://hf-mirror.com \
# PyPI 访问慢时使用镜像
UV_DEFAULT_INDEX=https://mirrors.aliyun.com/pypi/simple/ \
bash plugins/voice-input/scripts/setup.sh
```

沙箱或容器隐藏了 GPU 时，可以强制指定 CUDA PyTorch：

```sh
VOICE_INPUT_TORCH_INDEX=https://download.pytorch.org/whl/cu128 \
bash plugins/voice-input/scripts/setup.sh
```

替换模型仓库：

```sh
VOICE_INPUT_MODEL_REPO=Qwen/Qwen3-ASR-0.6B \
bash plugins/voice-input/scripts/setup.sh
```

## 4. 手动部署

### 4.1 创建虚拟环境

推荐使用 `uv`：

```sh
DATA_DIR="${DSH_HOME:-$HOME/.dsh}/voice-input"
mkdir -p "$DATA_DIR"
uv venv --python 3.12 "$DATA_DIR/venv"
PYTHON="$DATA_DIR/venv/bin/python"
```

没有 `uv` 时使用 Python 3.12：

```sh
python3.12 -m venv "$DATA_DIR/venv"
PYTHON="$DATA_DIR/venv/bin/python"
PYTHON -m pip install --upgrade pip
```

### 4.2 安装 PyTorch

有 GPU（CUDA 12.8 兼容驱动）：

```sh
uv pip install --python "$PYTHON" \
  --index-url https://download.pytorch.org/whl/cu128 \
  --extra-index-url https://mirrors.aliyun.com/pypi/simple/ \
  --index-strategy unsafe-best-match \
  "torch==2.7.1+cu128" "torchaudio==2.7.1+cu128"
```

使用 pip 时：

```sh
"$PYTHON" -m pip install \
  --index-url https://download.pytorch.org/whl/cu128 \
  --extra-index-url https://mirrors.aliyun.com/pypi/simple/ \
  "torch==2.7.1+cu128" "torchaudio==2.7.1+cu128"
```

只有 CPU：

```sh
uv pip install --python "$PYTHON" \
  --index-url https://download.pytorch.org/whl/cpu \
  torch torchaudio
```

验证 CUDA：

```sh
"$PYTHON" -c "import torch; print(torch.__version__, torch.version.cuda, torch.cuda.is_available())"
```

期望看到类似：

```text
2.7.1+cu128 12.8 True
```

如果 `nvidia-smi` 报 NVML 错误但 `/dev/dxg` 存在，仍可通过 PyTorch 使用 GPU；以上命令会直接打印 `torch.cuda.is_available()` 的真实结果。

### 4.3 安装 qwen-asr

```sh
uv pip install --python "$PYTHON" qwen-asr==0.0.6
```

或：

```sh
"$PYTHON" -m pip install qwen-asr==0.0.6
```

`qwen-asr` 会安装固定版本的 `transformers` 以及 `librosa`、`soundfile` 等推理依赖。

### 4.4 安装 worker 包

在插件仓库根目录运行：

```sh
uv pip install --python "$PYTHON" --no-deps -e ./python
```

或：

```sh
"$PYTHON" -m pip install --no-deps -e ./python
```

这里使用 `--no-deps` 是因为 PyTorch 需要按 CUDA/CPU 源单独安装，不能让 pip 从 PyPI 自动选择错误的 torch 版本。安装后应能执行：

```sh
"$PYTHON" -m dsh_voice_input_worker --help
```

### 4.5 下载模型

方式 A：使用 Hugging Face：

```sh
"$PYTHON" - <<'PY'
import os
from huggingface_hub import snapshot_download

target = os.path.expanduser("~/.dsh/voice-input/model")
os.makedirs(target, exist_ok=True)
snapshot_download(
    repo_id="Qwen/Qwen3-ASR-1.7B",
    local_dir=target,
    allow_patterns=["*.json", "*.txt", "*.safetensors", "*.jinja", "*.model"],
)
PY
```

如果直接访问 Hugging Face 较慢：

```sh
HF_ENDPOINT=https://hf-mirror.com "$PYTHON" - <<'PY'
import os
from huggingface_hub import snapshot_download
data_dir = os.path.join(os.environ.get("DSH_HOME", os.path.expanduser("~/.dsh")), "voice-input", "model")
snapshot_download(
    repo_id="Qwen/Qwen3-ASR-1.7B",
    local_dir=data_dir,
    allow_patterns=["*.json", "*.txt", "*.safetensors", "*.jinja", "*.model"],
)
PY
```

方式 B：使用 ModelScope（国内网络更稳定时推荐）：

```sh
pip install -U modelscope
modelscope download \
  --model Qwen/Qwen3-ASR-1.7B \
  --local_dir "${DSH_HOME:-$HOME/.dsh}/voice-input/model"
```

方式 C：从其他机器复制已经下载好的模型目录：

```sh
rsync -av /path/from/model/ "${DSH_HOME:-$HOME/.dsh}/voice-input/model/"
```

模型目录至少应包含：

```text
config.json
generation_config.json
preprocessor_config.json
tokenizer_config.json
vocab.json
merges.txt
model-00001-of-00002.safetensors
model-00002-of-00002.safetensors
model.safetensors.index.json
```

## 5. 配置插件

插件默认从 `$DSH_HOME/voice-input` 读取 Python 和模型。若使用其他目录，在 profile patch 或插件 `cordis.patch.yml` 中覆盖：

```yaml
- insert:
    - id: voice-input
      name: '@local/voice-input'
      config:
        dataDir: /absolute/path/voice-input
        python: /absolute/path/voice-input/venv/bin/python
        model: /absolute/path/voice-input/model
        device: auto
        dtype: auto
        language: auto
        shortcut:
          code: KeyV
          modifiers: [alt, shift]
        annotation: '【语音转文字，可能存在同音字或识别错误，请结合上下文理解用户意图】'
```

常用部署字段：

| 字段 | 部署建议 |
|---|---|
| `python` | 指向已安装 torch、qwen-asr、worker 包的虚拟环境解释器 |
| `model` | 本地模型目录绝对路径；也可以写 Hugging Face repo id，首次请求时下载到缓存 |
| `device` | `auto` 自动选择 `cuda:0` 或 `cpu`；强制 GPU 写 `cuda:0`，强制 CPU 写 `cpu` |
| `dtype` | GPU/CPU 一般用 `auto`（CUDA/CPU 默认 `bf16`）；老显卡可显式指定 `fp32` |
| `language` | `auto` 自动识别；固定中文可写 `Chinese`，可降低误判语言概率 |
| `idleTimeoutMs` | GPU 显存紧张时可缩短（例如 300000），让空闲 worker 尽快退出 |
| `startupTimeoutMs` | 首次加载模型或下载模型较慢时可调大 |

`device: auto` 的判断发生在 Python 进程内，不是沙箱内的 `nvidia-smi` 判断；只要 worker 进程能看到 CUDA，就会使用 GPU。

## 6. 离线 / 内网部署

1. 在有网络的机器上运行 `scripts/setup.sh` 或按手动步骤准备 venv 和模型目录。
2. 将整个 `voice-input/venv` 和 `voice-input/model` 复制到目标机器相同或自定义路径。
3. 如果移动了插件仓库路径，editable 安装可能仍指向旧路径；建议在目标机器重新执行一次 `uv pip install --python "$PYTHON" --no-deps -e <插件目录>/python`，或者改用非 editable 安装：

   ```sh
   "$PYTHON" -m pip install --no-deps <插件目录>/python
   ```

4. 配置 `model` 指向本地模型目录，不要把 `HF_ENDPOINT` 或网络下载作为运行依赖。
5. 确认宿主机没有阻止 `python` 子进程访问 `/dev/dxg` 或 GPU 设备；如果只能用 CPU，设置 `device: cpu`。

## 7. 验证部署

### 7.1 检查 Python 运行时

```sh
PYTHON="${DSH_HOME:-$HOME/.dsh}/voice-input/venv/bin/python"
"$PYTHON" -c "import torch, transformers, qwen_asr; print(torch.__version__, torch.version.cuda, torch.cuda.is_available())"
"$PYTHON" -m dsh_voice_input_worker --help
```

### 7.2 运行单元测试

```sh
"$PYTHON" -m pytest -q plugins/voice-input/python/tests
```

如果还没安装 pytest：

```sh
uv pip install --python "$PYTHON" pytest
```

### 7.3 直接测试 worker（可选）

准备一段 16kHz 单声道 PCM16 WAV，然后向 worker 发送 JSON 行：

```sh
printf '{"id":1,"audioBase64":"%s"}\n' "$(base64 -w0 sample.wav)" | \
  "$PYTHON" -m dsh_voice_input_worker --model "$HOME/.dsh/voice-input/model" --device auto
```

应首先输出 `{"type":"ready",...}`，随后输出包含 `text` 和 `inferenceSeconds` 的结果行。

### 7.4 检查 DSH 路由

安装并启用插件后，在浏览器登录 DSH Web，然后在终端请求：

```sh
curl -s -b cookies.txt http://127.0.0.1:3080/api/voice-input.config
```

首次转写后，响应中的 `worker` 字段应报告：

```json
{
  "type": "ready",
  "device": "cuda:0",
  "dtype": "bf16",
  "loadMs": 3159
}
```

### 7.5 安装到 DSH

1. 克隆仓库到任意目录。
2. 运行 `bash scripts/setup.sh`。
3. 在 DSH Web 打开 **Plugins > Add plugin**，选择仓库目录；或使用本地 `plugin_manager` 安装 bundle 目录。
4. 刷新页面，确认输入框出现麦克风按钮。
5. 按 `Alt+Shift+V` 开始录音，再按一次停止，确认草稿插入带标注的文字。

## 8. 故障排查

| 现象 | 原因与处理 |
|---|---|
| `No module named dsh_voice_input_worker` | 未安装 worker 包，或插件移动后 editable 路径失效；重新执行 `uv pip install --python "$PYTHON" --no-deps -e ./python` |
| 一直使用 CPU | 检查 `torch.cuda.is_available()`；若为 `False`，确认安装的是 CUDA 版 PyTorch，必要时设置 `VOICE_INPUT_TORCH_INDEX` 重新安装 |
| 首次请求很慢 | CUDA 初始化、模型加载或首次下载导致；可先发一次 HTTP 请求预热，或调大 `startupTimeoutMs` |
| CUDA out of memory | 8 GB 显存同时加载其他模型容易 OOM；关闭其他 GPU 进程，只保留一个 worker，或切到 `device: cpu` / 0.6B 模型 |
| 模型下载卡住 | 设置 `HF_ENDPOINT=https://hf-mirror.com`，或使用 ModelScope 下载到同一个 `model` 目录 |
| 返回 503 `worker-unavailable` | Python 解释器路径、worker 包、模型目录或依赖缺失；查看 DSH Host 日志和手动启动 worker 的 stderr |
| 返回 400 `invalid-audio` | 音频不是 16kHz 单声道 PCM16 WAV，或超过 `maxAudioBytes` / `maxDurationSeconds` |
| 返回 401 | 请求缺少 DSH Web 认证 cookie；先在浏览器登录再复用 cookie |
| `ScriptProcessorNode is deprecated` 警告 | 当前音频采集实现使用的浏览器 API 警告，不影响功能；后续可迁移到 AudioWorklet |
| `Alt+Shift+V` 无效 | 被系统输入法/桌面环境占用；在配置的 `shortcut` 中换组合，或点击麦克风按钮 |

## 9. 模型更新与升级

更换模型时只需修改 `VOICE_INPUT_MODEL_REPO` 重新准备模型目录，或在插件配置里修改 `model`：

- `Qwen/Qwen3-ASR-0.6B`：更小、更快、显存占用更低，适合 8 GB 以下显存或 CPU。
- 其他 Hugging Face/ModelScope 模型：确保 `qwen-asr 0.0.6` 支持其架构，并且输出格式与 `transcribe()` 兼容。

升级 `qwen-asr` 或 PyTorch 前，保留已验证的 `venv` 备份；升级后重新运行单元测试和真实 WAV 推理测试。

## 10. 当前限制

- 当前 worker 使用 `qwen-asr` 的 transformers 后端，不支持原生 token 级流式；实时转写由浏览器分段和重新解码实现，详见 [IMPLEMENTATION.md](IMPLEMENTATION.md)。
- `qwen-asr` 的流式 API 需要额外安装 vLLM 后端；vLLM 0.14 需要 `torch 2.9.1+cu128` 和 `torchvision`，在 8 GB 显存上需要单独评估显存和依赖兼容性。
- worker 串行处理请求；同一时间只建议运行一个插件实例或一个独立 worker。
