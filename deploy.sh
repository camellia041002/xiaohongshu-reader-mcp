#!/bin/sh
set -eu
cd "$(dirname "$0")"
if [ "$#" -gt 1 ] || { [ "$#" -eq 1 ] && [ "$1" != "--chatgpt" ]; }; then
  echo "用法：sh deploy.sh [--chatgpt]" >&2
  exit 1
fi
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
if [ "${1:-}" = "--chatgpt" ]; then
  if [ "${XHS_CHATGPT_LINK_ID+x}" = x ]; then
    echo "请先取消终端中同名环境变量，避免覆盖 .env 中的私人链接。" >&2
    exit 1
  fi
  if [ ! -f .env ] || [ -L .env ]; then
    echo "请使用项目目录中的常规 .env 文件。" >&2
    exit 1
  fi
  if ! grep -Eq '^[[:space:]]*(export[[:space:]]+)?XHS_CHATGPT_LINK_ID[[:space:]]*=' .env; then
    link_id=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')
    [ "${#link_id}" -eq 64 ] || exit 1
    printf '\nXHS_CHATGPT_LINK_ID=%s\n' "$link_id" >> .env
    unset link_id
  fi
  if [ "$(grep -Ec '^[[:space:]]*(export[[:space:]]+)?XHS_CHATGPT_LINK_ID[[:space:]]*=' .env)" -ne 1 ] ||
     ! grep -Eq '^XHS_CHATGPT_LINK_ID=[a-f0-9]{64}$' .env; then
    echo "请检查 .env 中的 XHS_CHATGPT_LINK_ID，不能重复或留空。" >&2
    exit 1
  fi
fi
docker compose up -d --build --wait
if [ "${1:-}" = "--chatgpt" ]; then
  echo 'ChatGPT 私人链接已启用。用 .env 中的 XHS_CHATGPT_LINK_ID 填入 https://你的域名/chatgpt/此处填入/mcp。请勿分享完整链接。'
fi
echo '服务就绪 | 本机 http://127.0.0.1:8787/mcp 或 /read'
echo '查看服务状态用 docker compose ps。远程访问还需配置 HTTPS，详见 README。'
