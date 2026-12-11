"""好好说话文字陪练服务。"""

import argparse
import base64
import hmac
import json
import mimetypes
import os
import sqlite3
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

from workspace import Workspace, WorkspaceConflict

WEB = Path(__file__).resolve().parent
ROOT = WEB.parent
SKILL = ROOT / ".agents/skills/talkwell-coach"
CONFIG = ROOT / "docs/通用Agent开发与Skill验证/公司开发资料/配置/连接配置.json"


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


LIBRARY = read_json(SKILL / "references/scenarios.json")
COURSE = read_json(SKILL / "references/curriculum.json")
PROFILES = read_json(WEB / "profiles.json")
METHODS = {method["id"]: method for method in LIBRARY["methods"]}
SCENES = {s["key"]: (method["id"], s) for method in METHODS.values() for s in method["scenes"]}
COUPLES = {s["key"]: s for s in LIBRARY["couples"]}
SKILL_TEXT = (SKILL / "SKILL.md").read_text(encoding="utf-8").split("---", 2)[-1].strip()
STATIC = {"/": "index.html", "/base.css": "base.css", "/layout.css": "layout.css",
          "/app.js": "app.js", "/workspace.js": "workspace.js", "/otter.webp": "otter.webp"}


class ModelError(Exception):
    pass


def clean(value, limit=3200):
    if not isinstance(value, str) or len(value) > limit:
        raise ValueError("文字较长或格式有误，请调整后重试。")
    return value.strip()


def context_for(data):
    key = data.get("key", "")
    speaker = int(data.get("speaker", 0))
    if speaker not in (0, 1):
        raise ValueError("请选择一种练习角色。")
    people = PROFILES["people"]
    clues = []
    character_note = ""
    if key in COUPLES:
        case = COUPLES[key]
        method = case["methods"][speaker]
        title, facts, relation = case["title"], case["facts"], "伴侣"
        player, other = people[speaker], people[1 - speaker]
        role_note = case["sides"][speaker]["focus"]
        candidates = case["clues"]
    elif key in SCENES:
        method, case = SCENES[key]
        title, facts, relation = case["title"], case["facts"], case["relationship"]
        player, other = "我", "同事" if relation == "工作" else relation
        role_note = ""
        character_note = case["reply"]
        candidates = []
    elif key == "own":
        facts, relation = clean(data.get("facts")), clean(data.get("relationship"), 30)
        if not facts or not relation:
            raise ValueError("请写下经过，并选择你想和谁聊。")
        title, method = facts[:28], data.get("method", "")
        if method and method not in COURSE:
            raise ValueError("请选择现有方法。")
        player, other = ("我", "同事" if relation == "工作" else relation)
        if relation == "伴侣" and data.get("useProfile") is True:
            player, other = people[speaker], people[1 - speaker]
        role_note = clean(data.get("goal", ""))
        candidates = next((c["clues"] for c in COUPLES.values() if c["facts"] == facts), [])
    else:
        raise ValueError("没有找到这个情景。")
    if data.get("useProfile") is True and relation == "伴侣" and candidates:
        order = data.get("reportOrder", [0, 1])
        if order not in ([0, 1], [1, 0]):
            raise ValueError("报告归属无效。")
        for i, clue in enumerate(candidates):
            ranks = PROFILES["reports"][order[i]]["ranks"]
            if clue["evidence"] in facts and clue["theme"] in ranks[:10]:
                clues.append({"编号": "P" + str(i + 1), "人物": people[i], "才干": clue["theme"], "排名": ranks.index(clue["theme"]) + 1,
                              "当次线索": clue["evidence"]})
    lesson = COURSE.get(method)
    if key in COUPLES:
        lesson = {**lesson, "goal": COUPLES[key]["roleGoals"][speaker]}
    scope = {"情景": title, "经过": facts, "关系": relation, "练习者": player, "模拟角色": other,
             "练习背景": role_note, "训练目标": lesson, "待核实的画像线索": clues}
    if data.get("helpful"):
        scope["本人确认的相似实聊做法"] = clean(data["helpful"])
    if key == "couple-2" and data.get("useProfile") is True:
        scope["仪式感自评"] = "总表中小媛的重要度/满意度为4/2，小元为3/3，练习材料另记小元4/4。两者都只可作为询问线索。"
        confirmed = data.get("checkedScores")
        if isinstance(confirmed, dict):
            scope["此次本人核对的仪式感自评"] = {name: v for name, v in confirmed.items() if name in people
                and isinstance(v, list) and len(v) == 2 and all(type(n) is int and 1 <= n <= 5 for n in v)}
    return scope, method, character_note


def model_call(messages, *, structured=False):
    try:
        config = read_json(Path(os.environ.get("TALKWELL_MODEL_CONFIG", CONFIG)))["model"]
        payload = {"model": config["model"], "messages": messages, "stream": False,
                   "thinking": {"type": "disabled"}, "max_tokens": 1100 if structured else 340}
        if structured:
            payload["response_format"] = {"type": "json_object"}
        req = Request(config["base_url"].rstrip("/") + "/chat/completions",
                      data=json.dumps(payload, ensure_ascii=False).encode(),
                      headers={"Authorization": "Bearer " + config["api_key"], "Content-Type": "application/json"})
        with urlopen(req, timeout=45) as stream:
            answer = json.load(stream)["choices"][0]["message"]["content"]
        if not isinstance(answer, str) or not answer.strip():
            raise ModelError("模型这次没有返回文字，可以重试。")
        return json.loads(answer) if structured else answer.strip()
    except HTTPError as exc:
        label = {401: "模型网关鉴权失败", 403: "模型网关拒绝了这次请求", 429: "模型网关正忙"}.get(exc.code, "模型网关暂时不可用")
        raise ModelError(label + "，本次对话仍然保留。") from None
    except (URLError, TimeoutError, ConnectionError):
        raise ModelError("暂时连不上公司模型网关，请稍后重试。") from None
    except (OSError, KeyError, TypeError, IndexError, ValueError):
        raise ModelError("模型配置或回复格式暂时不可用，请重试。") from None


def practice(data):
    mode = data.get("mode")
    if mode not in ("opening", "reply", "hint", "review"):
        raise ValueError("未知的练习操作。")
    scope, method, character_note = context_for(data)
    raw = data.get("messages", [])
    if not isinstance(raw, list):
        raise ValueError("对话格式有误。")
    history = []
    for msg in raw:
        if not isinstance(msg, dict) or msg.get("role") not in ("user", "assistant"):
            raise ValueError("对话角色有误。")
        content = clean(msg.get("content"))
        if not content or (history and history[-1]["role"] == msg["role"]):
            raise ValueError("对话顺序有误。")
        history.append({"role": msg["role"], "content": content})
    context = json.dumps(scope, ensure_ascii=False)
    base = SKILL_TEXT + "\n下列情景资料用于演练。以指定模式作答。说话自然、简短。\n" + context
    if mode == "reply":
        if not history or history[-1]["role"] != "user":
            raise ValueError("请先发送你想说的话。")
        background = "\n只给扮演者的背景线索，随实际对话自然透露：" + character_note if character_note else ""
        text = model_call([{"role": "system", "content": base + background + "\n当前为扮演模式。只输出对方此刻开口说的话。不要代写用户下一句，也不做教练点评。"},
                           *history])
        return {"text": text, "clues": scope["待核实的画像线索"]}
    if mode == "opening":
        instruction = ('为这段练习选择目标并生成模拟角色的第一句。返回 JSON {"method":"目标编号","text":"开场白"}。'
                       + "已有目标时沿用。可选目标：" + json.dumps(COURSE, ensure_ascii=False))
        cue = clean(data.get("cue", ""))
        result = model_call([{"role": "system", "content": base + "\n" + instruction},
                             {"role": "user", "content": "对方说过的原话：" + cue if cue else "请开始这个情景。"}], structured=True)
        if not isinstance(result, dict) or result.get("method") not in COURSE or not isinstance(result.get("text"), str) or not result["text"].strip():
            raise ModelError("这次开场格式不完整，可以重试。")
        return {"method": method or result["method"], "text": cue or result["text"].strip()}
    transcript = []
    user_turns = 0
    for msg in history:
        if msg["role"] == "user":
            user_turns += 1
        transcript.append({"用户回合": user_turns, "谁": "练习者" if msg["role"] == "user" else "模拟对方", "原话": msg["content"]})
    material = {"role": "user", "content": json.dumps(transcript, ensure_ascii=False)}
    if mode == "hint":
        return {"text": model_call([{"role": "system", "content": base + "\n当前为教练提示。围绕最新一句给一个观察和一个可尝试的动作，最多两句。"},
                                    material])}
    first = int(data.get("firstTurn", 1))
    if first < 1 or first > user_turns:
        raise ValueError("先说说你自己的回应，再来复盘。")
    instruction = (f"当前为写给练习者的教练复盘，以第二人称「你」交流。通读全部发言，从用户回合 {first} 至 {user_turns} 中选择一个最值得重看的转折。"
                   '仅返回 JSON {"turn":用户回合整数,"learning":"用户实际做了什么，与目标的关系",'
                   '"effect":"紧接的模拟回应提供了什么证据，或还缺什么证据",'
                   '"transfer":"现实中遇到什么信号时做什么，留意什么反馈","profile":null}。每项一至两句。'
                   '只有确实用到候选才干、当前言行支持且未经纠正时，profile 可为 {"id":"候选编号","question":"下次可向本人核实这一推测的具体问题"}。'
                   "先对照本次训练目标的观察点说明做到哪一步。提议和已经同意的安排分清。没有出现的效果和真实人物的想法不能补写。")
    result = model_call([{"role": "system", "content": base + "\n" + instruction}, material], structured=True)
    if (not isinstance(result, dict) or type(result.get("turn")) is not int or not first <= result["turn"] <= user_turns
            or not all(isinstance(result.get(k), str) and result[k].strip() for k in ("learning", "effect", "transfer"))):
        raise ModelError("复盘没有定位到有效发言，记录已保留，可以重新生成。")
    candidate = result.get("profile")
    result["profile"] = None
    if isinstance(candidate, dict) and isinstance(candidate.get("question"), str) and candidate["question"].strip():
        selected = next((v for v in scope["待核实的画像线索"] if v["编号"] == candidate.get("id")), None)
        if selected:
            result["profile"] = {**selected, "question": candidate["question"].strip()}
    # 换说法单独用当时的上下文生成，避免把后来才知道的原因写进当时的开场。
    end = next(i for i,t in enumerate(transcript) if t["用户回合"] == result["turn"] and t["谁"] == "练习者")
    rewrite = model_call([{"role": "system", "content": base +
        '\n教练任务：将最后一句练习者原话换成能直接开口的说法。只用当时已经公开的事实、保留说话人的立场。返回 JSON {"words":"练习者用第一人称说的话"}。words 里只放对白。'},
        {"role": "user", "content": json.dumps(transcript[:end+1], ensure_ascii=False)}], structured=True)
    if not isinstance(rewrite, dict) or not isinstance(rewrite.get("words"), str) or not rewrite["words"].strip():
        raise ModelError("改口示例暂未生成，对话已保留，可以重新复盘。")
    result["alternative"] = rewrite["words"].strip()
    return {"review": result, "clues": scope["待核实的画像线索"]}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def send_body(self, status, content, mime, headers=None):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
        self.send_header("Referrer-Policy", "no-referrer")
        for name, value in (headers or {}).items():
            self.send_header(name, value)
        self.end_headers()
        try:
            self.wfile.write(content)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def json_result(self, status, value):
        self.send_body(status, json.dumps(value, ensure_ascii=False).encode(), "application/json; charset=utf-8")

    def authorize(self, *, write=False):
        port = self.server.server_port
        host = self.headers.get("Host", "").lower()
        expected = self.server.origin
        if not expected and host in (f"127.0.0.1:{port}", f"localhost:{port}"):
            expected = "http://" + host
        origin = self.headers.get("Origin")
        if not expected or host != urlsplit(expected).netloc or ((write or origin) and origin != expected):
            self.json_result(403, {"error": "请使用配置的好好说话访问地址。"})
            return False
        if self.server.credentials is not None:
            scheme, _, encoded = self.headers.get("Authorization", "").partition(" ")
            try:
                supplied = base64.b64decode(encoded, validate=True) if scheme.lower() == "basic" else b""
            except ValueError:
                supplied = b""
            if not hmac.compare_digest(supplied, self.server.credentials):
                self.send_body(401, "请输入好好说话的访问账号。".encode(), "text/plain; charset=utf-8",
                               {"WWW-Authenticate": 'Basic realm="TalkWell", charset="UTF-8"'})
                return False
        return True

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/healthz":
            return self.json_result(200, {"status": "ok"})
        if not self.authorize():
            return
        if path == "/api/catalog":
            return self.json_result(200, {**LIBRARY, **PROFILES, "course": COURSE})
        if path == "/api/workspace":
            try:
                return self.json_result(200, self.server.workspace.read())
            except sqlite3.Error:
                return self.json_result(503, {"error": "暂时读取不到练习资料，请重试。"})
        if path not in STATIC:
            return self.json_result(404, {"error": "页面不存在。"})
        file = WEB / STATIC[path]
        mime = "text/javascript" if file.suffix == ".js" else mimetypes.guess_type(file.name)[0]
        self.send_body(200, file.read_bytes(), mime or "application/octet-stream")

    def do_POST(self):
        if not self.authorize(write=True):
            return
        if self.path not in ("/api/practice", "/api/workspace"):
            return self.json_result(404, {"error": "操作不存在。"})
        try:
            size = int(self.headers.get("Content-Length", 0))
            limit = 16_777_216 if self.path == "/api/workspace" else 1_048_576
            if size > limit:
                return self.json_result(413, {"error": "这次提交的内容过长。"})
            if size <= 0 or self.headers.get_content_type() != "application/json":
                raise ValueError("请求格式或大小超出范围。")
            self.connection.settimeout(20)
            data = json.loads(self.rfile.read(size))
            if not isinstance(data, dict):
                raise ValueError("需要一个对话对象。")
            if self.path == "/api/workspace":
                self.json_result(200, self.server.workspace.write(data))
            else:
                self.json_result(200, practice(data))
        except WorkspaceConflict as exc:
            self.json_result(409, {"error": "另一台设备或标签页刚保存了这项内容。", "keys": exc.keys})
        except sqlite3.Error:
            self.json_result(503, {"error": "暂时无法保存练习资料，请重试。"})
        except TimeoutError:
            self.json_result(408, {"error": "上传超时，请重试。"})
        except ModelError as exc:
            self.json_result(502, {"error": str(exc)})
        except (ValueError, TypeError, KeyError):
            self.json_result(400, {"error": "这次练习资料不完整，请检查输入后再试。"})


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8731)
    parser.add_argument("--host", default="127.0.0.1")
    args = parser.parse_args()
    origin = os.environ.get("TALKWELL_ORIGIN", "").rstrip("/").lower()
    username, password = os.environ.get("TALKWELL_USER", "talkwell"), os.environ.get("TALKWELL_PASSWORD", "")
    if origin:
        target = urlsplit(origin)
        if target.scheme != "https" or not target.hostname or target.username is not None or target.path or target.query or target.fragment:
            parser.error("TALKWELL_ORIGIN 应是手机访问时使用的 HTTPS 来源。")
        if not username or ":" in username or not password:
            parser.error("请配置 TALKWELL_USER 和 TALKWELL_PASSWORD。")
    elif args.host != "127.0.0.1":
        parser.error("局域网或容器部署需要配置 TALKWELL_ORIGIN 和访问口令。")
    store = Workspace(Path(os.environ.get("TALKWELL_DATA_DIR", ROOT / ".talkwell-data")) / "talkwell.sqlite3")
    with ThreadingHTTPServer((args.host, args.port), Handler) as server:
        server.origin = origin
        server.credentials = f"{username}:{password}".encode() if origin else None
        server.workspace = store
        print(f"好好说话 · {origin or f'http://127.0.0.1:{server.server_port}'}/", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
