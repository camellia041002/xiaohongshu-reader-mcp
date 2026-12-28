FROM node:22-bookworm-slim AS node
FROM python:3.12-slim-bookworm
COPY --from=node /usr/local/bin/node /usr/local/bin/node
RUN apt-get update && apt-get install -y --no-install-recommends libstdc++6 libatomic1 libgomp1 ca-certificates \
    && rm -rf /var/lib/apt/lists/* && useradd --uid 10001 --create-home reader
WORKDIR /app
RUN install -d -o reader -g reader -m 700 /home/reader/.cache/xiaohongshu-reader-mcp
ENV PIP_NO_CACHE_DIR=1 PYTHONDONTWRITEBYTECODE=1 XHS_HOST=0.0.0.0
COPY requirements.txt image_ocr.py *.mjs LICENSE THIRD_PARTY.md ./
COPY vendor/ ./vendor/
RUN node setup.mjs --container
USER reader
EXPOSE 8787
HEALTHCHECK --interval=15s --timeout=4s --start-period=5s --retries=3 \
    CMD ["node","-e","fetch('http://127.0.0.1:8787/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node","http.mjs"]
