#!/bin/sh
set -eu
cd "$(dirname "$0")"
if ! docker compose version >/dev/null 2>&1; then
  echo "需要先安装 Docker 和 Compose v2。" >&2
  exit 1
fi
umask 077
if [ ! -e .env ]; then
  key=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')
  [ "${#key}" -eq 64 ] || exit 1
  (set -C; printf 'XHS_API_KEY=%s\n' "$key" > .env)
  unset key
  echo "访问密钥已保存到当前目录 .env，切勿发给别人。"
fi
docker compose up -d --build --wait
echo '服务就绪 | 本机 http://127.0.0.1:8787/mcp 或 /read'
echo '查看服务状态用 docker compose ps。远程访问还需配置 HTTPS，详见 README。'
