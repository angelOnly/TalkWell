# CNB 与 Kubernetes 部署

## 配置文件

把[部署模板](部署模板/)复制到项目 Git 根目录，包含隐藏的 `.cnb.yml` 和 `.cnb/`。将文件内容和两个 `workload_env` 文件名里的 `demo-agent` 统一换成项目名。模板是接入起点，启动命令、镜像、分支、资源和环境目标都要按项目实际情况确认；复制模板不代表已经完成部署。

| 文件 | 用途和写法 |
| --- | --- |
| [Dockerfile](部署模板/Dockerfile) | 用 `COPY . .` 复制项目根目录的文件，安装依赖并启动应用。把 `python -m app.main` 换成实际启动命令。用 `requirements.txt` 管理依赖的项目，把 `pip install` 的安装目标改成 `-r requirements.txt`。 |
| [k8s.yml](部署模板/k8s.yml) | 定义 Deployment 和 Service。统一替换工作负载名、容器名、Service 名、标签、选择器和镜像里的项目名。默认端口 `8080`，CPU 请求 `250m`、上限 `1` 核，内存请求 `256Mi`、上限 `1Gi`，临时磁盘请求 `512Mi`、上限 `2Gi`。 |
| [.cnb.yml](部署模板/.cnb.yml) | 定义什么时候触发发布。把 `push` 上一层的 `main` 改成项目自动发测试的分支。`tag_deploy.<环境名>` 对应 CNB 页面上的部署入口。 |
| [.cnb/tag_deploy.yml](部署模板/.cnb/tag_deploy.yml) | 定义 Tag 页面显示的部署环境和审批角色。环境的 `name` 要与 `.cnb.yml` 中 `tag_deploy.` 后面的名字一致。 |
| [.cnb/workload_env.demo-agent-test.yml](部署模板/.cnb/workload_env.demo-agent-test.yml) | 指定测试发布目标，模板用 `KUBECF_SUANFA_TEST`。 |
| [.cnb/workload_env.demo-agent.yml](部署模板/.cnb/workload_env.demo-agent.yml) | 指定正式发布目标，模板用 `KUBECF_SUANFA`。 |

流水线名要与 `workload_env.<流水线名>.yml` 对得上，例如 `demo-agent-test` 对应 `workload_env.demo-agent-test.yml`。`NAME` 和 `CONTAINER` 分别填 `k8s.yml` 中的 Deployment 名和容器名，`IMAGE` 填项目的镜像仓库路径，`NS` 填命名空间，`DOCKERFILE` 填构建文件名。沿用公司模板时，集群配置键、命名空间和 Dockerfile 文件名通常可以直接保留。

## 开发人员怎么发布

- **测试环境**。提交代码并推送到 `.cnb.yml` 指定的 Git 分支，例如 `git push origin main`。CNB 收到推送后自动部署测试环境。
- **正式环境**。给要发布的 Git 提交创建 Tag 并推送，例如在该提交上执行 `git tag v1.0.0`、`git push origin v1.0.0`。推送 Tag 后，在浏览器打开 CNB 的 Tag 详情页，选择正式环境，点击「部署」并按页面要求完成审批，CNB 才会部署正式环境。
