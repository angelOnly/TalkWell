FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 TALKWELL_DATA_DIR=/data
WORKDIR /app
RUN mkdir /data && chown 10001:10001 /data
COPY prototype/ ./prototype/
COPY .agents/skills/talkwell-coach/ ./.agents/skills/talkwell-coach/
USER 10001:10001
EXPOSE 8731
CMD ["python", "prototype/server.py", "--host", "0.0.0.0"]
