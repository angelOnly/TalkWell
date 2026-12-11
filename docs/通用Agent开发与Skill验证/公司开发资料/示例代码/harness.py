"""使用公司模型网关启动 DeepSeek Harness，按需加载 Skill 和 MCP。"""

import json
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory

from deepseek_harness import DeepSeekHarness


@contextmanager
def agent(*, base_url, api_key, model, cwd=None, skill_dir=None, mcp_url=None, system_prompt_path=None):
    """创建独立的 Harness 运行目录，退出时关闭运行时并清理目录。"""
    provider = {
        "reasoning": "off",
        "compat": {"thinkingFormat": "deepseek", "supportsDeveloperRole": False},
        "api": "openai-completions",
        "apiKeyEnv": "HUNYUAN_API_KEY",
        "baseURL": base_url,
        "defaultContextWindow": 262144,
        "defaultMaxTokens": 32768,
        "models": [{"id": model, "reasoningEfforts": {"off": "none", "high": "high"}}],
    }
    patches = [
        {"id": "llm-pi-ai", "config": {"providers": {"company": provider}}},
        {"id": "agent-instructions", "disabled": True},
    ]
    # 沿用应用接入时的工具配置，由接入方通过 MCP 提供所需工具。
    disabled = (
        "tool-bash", "tool-pwsh", "tool-jobs", "tool-fs", "tool-fs-search",
        "tool-web", "tool-subagent", "tool-subagent-fork", "tool-workflow",
        "tool-todo", "tool-goal", "tool-working-directory",
        "tool-result-pruner", "compaction-basic", "spill-policy",
    )
    patches.extend({"id": name, "disabled": True} for name in disabled)
    if system_prompt_path is not None:
        prompt = Path(system_prompt_path).read_text(encoding="utf-8")
        patches.append({"id": "system-prompt", "config": {"personaPrefix": prompt}})
    if skill_dir is not None:
        patches.append({
            "id": "skill-filesystem",
            "config": {"customSkillDirs": [str(Path(skill_dir).resolve())]},
        })
    if mcp_url is not None:
        patches.append({"insert": [{
            "id": "company-mcp",
            "name": "@deepseek-ai/dsh-mcp-client",
            "config": {
                "transport": "streamable-http",
                "serverName": "company",
                "url": mcp_url,
                "failOnStartupError": True,
                "toolCallTimeoutMs": 300000,
            },
        }]})

    # 密钥放在运行时环境里，补丁只记录环境变量名。
    with TemporaryDirectory(prefix="company-harness-") as folder:
        home = Path(folder) / "home"
        home.mkdir()
        patch = Path(folder) / "plugins.json"
        patch.write_text(json.dumps(patches, ensure_ascii=False), encoding="utf-8")
        with DeepSeekHarness(
            profile="sdk",
            provider="company",
            model=model,
            reasoning_effort="high",
            cwd=str(Path(cwd or Path.cwd()).resolve()),
            dsh_home=str(home),
            patches=(str(patch),),
            env={"DSH_TELEMETRY_MODE": "OFF", "HUNYUAN_API_KEY": api_key},
            request_timeout_seconds=1200,
        ) as harness:
            yield harness
