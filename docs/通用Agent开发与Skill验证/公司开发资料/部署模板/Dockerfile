FROM ifeng.tencentcloudcr.com/suanfa/python:3.12

ENV TZ=Asia/Shanghai \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    HOME=/tmp

WORKDIR /app

# 以项目根目录作为构建上下文，由根目录的 .dockerignore 排除无需打包的文件。
COPY . .
RUN python -m pip install --no-cache-dir --index-url https://mirrors.tencent.com/pypi/simple . \
    && groupadd -g 10001 app \
    && useradd -u 10001 -g 10001 -M app

# 以普通用户运行。用户 ID 和组 ID 与 k8s.yml 保持一致，临时文件写入 /tmp。
USER 10001:10001

# 应用的实际监听地址须为 0.0.0.0，端口与 K8s Service 的 targetPort 一致。
EXPOSE 8080

# 将 app.main 换成项目的实际启动模块。
CMD ["python", "-m", "app.main"]
