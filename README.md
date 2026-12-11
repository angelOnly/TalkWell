# 好好说话

手机网页上的文字情景陪练。选一个场景，和 AI 扮演的对方聊几轮，结束后回看改变对话走向的那句话，也可以从那里再练一次。情景库、情绪暂停、实聊记录、方法卡和按需参考的盖洛普资料在同一个应用里。

## 本机体验

在项目目录运行以下命令，然后打开终端显示的地址。

```powershell
python -B prototype/server.py --port 8732
```

本机默认读取项目原有的公司 DeepSeek 配置。SQLite 文件位于 `.talkwell-data/talkwell.sqlite3`。可以用 `TALKWELL_MODEL_CONFIG` 指定另一份配置，用 `TALKWELL_DATA_DIR` 指定数据目录。网页上的「记录 → 数据备份」可以下载或导入保存过的资料。

如果旧原型仍在 8731，在原来的标签页打开旧地址并下载数据，再到 8732 的备份页导入。同一个地址升级且旧浏览器数据仍在时，新版会导入未保存到服务端的旧条目。

## 部署到 NAS

需要 NAS 能访问现有 DeepSeek 网关，并有可供手机访问的 HTTPS 域名。文字版只在 NAS 上运行一个 Python Web 进程和 SQLite。

1. 把项目代码复制到 NAS。在项目根目录创建 `.env`，填入自己用的域名和访问口令。

   ```dotenv
   TALKWELL_ORIGIN=https://talkwell.example.com
   TALKWELL_USER=talkwell
   TALKWELL_PASSWORD='换成你自己的长口令'
   TALKWELL_PORT=8731
   ```

2. 创建 `config/model.json`。从公司资料的连接配置中只取 `model` 这一段，保留它的外层对象。确保容器用户能读到这份文件。Compose 将它只读挂载。

   ```json
   {
     "model": {
       "base_url": "https://你的公司网关/v1",
       "model": "公司分配的模型名称",
       "api_key": "公司分配的密钥"
     }
   }
   ```

3. 启动容器。

   ```sh
   docker compose up -d --build
   docker compose ps
   ```

4. 在 NAS 的 HTTPS 反向代理中，将 `TALKWELL_ORIGIN` 对应的域名转发到宿主机上的 `http://127.0.0.1:8731`，并保留来访的 `Host`。如果改了 `TALKWELL_PORT`，同步改转发端口。代理需要允许单次模型请求等待约 100 秒。若代理本身是另一个容器，将它接入应用的 Docker 网络并指向 `http://talkwell:8731`。
5. 在手机打开该 HTTPS 地址，输入访问账号和口令。先选一个内置场景，对话并结束复盘，再刷新验证记录。

这是一套共用的家庭资料库，凡是使用该口令的人都能看到相同的记录。挂载卷 `talkwell-data` 保存 SQLite 数据，重建应用容器后仍会保留。需要换设备或迁移时，可以在网页的备份页下载 JSON。导入只增加缺少的条目，已有的内容以当前资料库为准。备份包含私人的实聊文本和画像设置，保存在自己的设备上。

语音接入暂留在产品设计里。[产品设计与交互](docs/产品原型/好好说话训练系统_整合版产品设计与开发方案_V1.0.md)

## 回归检查

```sh
python -B -m unittest discover -s prototype -v
```
