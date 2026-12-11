# DeepSeek Harness 使用说明

DeepSeek Harness 是 DeepSeek 开源的 Agent 运行时，命令名是 `dsh`，仓库使用 MIT 许可证。

本目录提供从 TimeLine 接入方式提取的 Python 封装。调用顺序是启动可选的 MCP 工具服务 → 构造 `DeepSeekHarness` → 调用 `harness.run(task)` → 退出上下文并清理运行目录。接入其他公司项目时，可直接复制封装并传入该项目的配置。[harness.py](示例代码/harness.py)

## 1. 安装 Python SDK 和运行时

在目标项目的 Python 环境中执行以下命令。SDK 会自动依赖同版本的运行时，这里显式列出两个包便于核对。运行时 wheel 自带 `dsh`，常规使用只需目标环境里的 Python。

```sh
python -m pip install "deepseek-harness-sdk==0.2.1rc2" "deepseek-harness-runtime-bin==0.2.1rc2"
python -m pip show deepseek-harness-sdk deepseek-harness-runtime-bin
dsh --version
```

上述 Python 包版本对应的 CLI 版本显示为 `0.2.1-rc.2`。请确认 `python`、`pip` 和 `dsh` 来自同一个环境。如果 pip 找不到运行时 wheel，按 Python 版本和操作系统架构核对发布文件。[运行时 wheel 列表](https://pypi.org/project/deepseek-harness-runtime-bin/0.2.1rc2/#files) · [官方 Python SDK 指南](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/python-sdk.zh.md)

## 2. 运行一条最小任务

### 使用公司模型网关

从项目根目录进入本资料的 `示例代码` 目录，运行下面的命令。示例从同一资料内的连接配置读取 `model`。复制到新项目时，带上 [harness.py](示例代码/harness.py)，用新项目的配置提供 `base_url`、`api_key` 和 `model`，并用 `cwd` 指定项目根目录。[连接配置说明](接口与数据库.md)

```sh
cd "docs/通用Agent开发与Skill验证/公司开发资料/示例代码"
python - <<'PY'
from config import load_config
from harness import agent

settings = load_config()["model"]
with agent(
    base_url=settings["base_url"],
    api_key=settings["api_key"],
    model=settings["model"],
    cwd="../../../..",  # 从当前示例代码目录回到项目根目录
) as harness:
    result = harness.run("只回复 HARNESS_OK。")
    if result.finish_reason != "completed":
        raise RuntimeError(f"Harness 任务结束原因：{result.finish_reason}")
    print(result.final_response)
PY
```

### 使用 DeepSeek 官方 API

在目标项目根目录，把下面的示例保存为 `harness_smoke.py`，再用目标环境的 Python 运行。未设置 `DEEPSEEK_API_KEY` 时会提示输入密钥。可用 `DEEPSEEK_MODEL` 指定账户可调用的模型。[DeepSeek 开放平台](https://platform.deepseek.com/)

```python
import os
from getpass import getpass
from pathlib import Path
from tempfile import TemporaryDirectory

from deepseek_harness import DeepSeekHarness

api_key = os.environ.get("DEEPSEEK_API_KEY") or getpass("DeepSeek API Key: ")
if not api_key.strip():
    raise SystemExit("请提供 DeepSeek API Key。")

# 每次试跑使用独立的 Harness 配置和会话目录。
with TemporaryDirectory(prefix="dsh-smoke-") as dsh_home:
    with DeepSeekHarness(
        profile="sdk",
        provider="deepseek-official",
        model=os.environ.get("DEEPSEEK_MODEL", "deepseek-flash"),
        cwd=str(Path.cwd()),
        dsh_home=dsh_home,
        env={"DEEPSEEK_API_KEY": api_key.strip()},
        request_timeout_seconds=120,
    ) as harness:
        result = harness.run("只回复 HARNESS_OK。")

    if result.finish_reason != "completed":
        last_turn = next(
            (event for event in reversed(result.events) if event.get("type") == "turn/end"),
            None,
        )
        raise RuntimeError(f"Harness 任务结束原因：{result.finish_reason}，终态事件：{last_turn}")
    print(result.final_response)
```

```sh
python harness_smoke.py
```

看到 `HARNESS_OK` 后，把 `harness.run(...)` 的参数换成你的任务。每次调用默认创建新会话。需要续聊时，保留同一个 `dsh_home`，再将上一轮的 `result.session_id` 作为下一次调用的 `session_id`。最小示例退出时会删除临时会话目录。

`cwd` 决定 Agent 的初始工作目录。首次试跑可以用空目录。官方预览版的工具可执行命令，附带的会话日志插件默认随 DeepSeek 请求上传会话日志；使用私有仓库前，可通过下面的 `patches` 方式把 `session-log-deepseek` 的 `config.enabled` 设为 `false`。模型仍会收到执行任务需要的输入。[官方安全说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/SAFETY.zh.md) · [会话日志设置](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/session/session-log-deepseek/README.zh.md)

## 3. 按需加载 Skill 和 MCP 工具

使用公司网关封装时，把 Skill 根目录传给 `agent(skill_dir=...)`。要加载自定义系统提示词，将 Markdown 文件路径传给 `system_prompt_path`。接 MCP 时，先启动工具服务，再把完整的 `/mcp` 地址传给 `mcp_url`。封装沿用应用接入时的工具配置，Shell、文件和 Web 等通用工具已关闭。

直接调用 SDK 时，把下面示例保存为 `harness.patch.yml`，留下需要的条目，将路径和地址替换为自己的配置，再给 `DeepSeekHarness(...)` 增加 `patches=(str(Path("harness.patch.yml").resolve()),)`。

```yaml
- id: skill-filesystem
  config:
    customSkillDirs:
      - /absolute/path/to/skills
- insert:
    - id: example-mcp
      name: "@deepseek-ai/dsh-mcp-client"
      config:
        transport: streamable-http
        serverName: example
        url: "http://127.0.0.1:8000/mcp"
        failOnStartupError: true
```

- **Skill**。把说明保存为 `skills/<技能名>/SKILL.md`，文件开头的 YAML frontmatter 填写 `name` 和 `description`。在任务中点名该 Skill，再检查运行结果是否遵循它的要求。[Skill 文件格式](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/skill/skill-filesystem/README.zh.md)
- **MCP**。用一个简单任务明确要求调用某个工具，在服务端确认实际收到了调用。启用 `failOnStartupError` 后，连接初始化失败会中止 Harness 启动。
- **模型服务**。接入 DeepSeek Messages 协议地址时，可给运行时设置 `DEEPSEEK_BASE_URL`。公司网关使用 OpenAI Chat Completions 协议，封装通过 `llm-pi-ai` 声明协议、端点、密钥环境变量和模型。[网关封装](示例代码/harness.py)

## 4. 用 Web 界面手动运行

在目标项目根目录运行 `dsh web`。如果浏览器未自动打开，复制终端打印的完整链接，包含启动令牌。默认本地端口是 `3080`，占用时可用 `dsh web --port 3081`。进入「设置 → 模型」填写并保存 API Key，点击「选择工作区」，添加并选中项目目录，创建会话后发送任务。终端按 `Ctrl+C` 关闭服务。[官方 Web UI 指南](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/index.zh.md)

## 常见失败

| 现象 | 怎么查 |
| --- | --- |
| 找不到 `dsh` 或 `deepseek_harness` | 核对 Python、pip 和 `dsh` 是否来自同一个环境，再看两个包的版本是否一致。 |
| 启动或模型调用失败 | 先看 Python 异常或任务的 `turn/end` 事件。鉴权错误检查 SDK 进程能否读到对应 Key。路由错误核对模型、提供方和端点协议。 |
| Skill 或工具未生效 | 核对是否用了 `sdk`、补丁和 Skill 路径是否正确、MCP 服务是否先启动，再查服务端是否收到了调用。 |
| Web 输入框不可用 | 点击「选择工作区」，添加并实际选中目标目录，再建会话。 |
