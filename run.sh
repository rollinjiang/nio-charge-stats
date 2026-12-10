#!/bin/zsh
# ============================================================
# NIO 充换电站看板 · 一键运行：抓取 -> 聚合
# 每天定时任务调用本脚本，自动更新数据与看板
# ============================================================
set -e
cd "$(dirname "$0")"

# Node 路径不要写死版本号（WorkBuddy 升级后旧版本目录会被清理）
if [ -n "$NODE" ] && [ -x "$NODE" ]; then
  :
elif command -v node >/dev/null 2>&1; then
  NODE="$(command -v node)"
else
  NODE="$(ls -d /Users/rollin/.workbuddy/binaries/node/versions/*/bin/node 2>/dev/null | tail -1)"
fi
NODE_PATH="${NODE_PATH:-/Users/rollin/.workbuddy/binaries/node/workspace/node_modules}"
export NODE_PATH

if [ -z "$NODE" ] || [ ! -x "$NODE" ]; then
  echo "[ERROR] 未找到 node，可执行：export NODE=/path/to/node" >&2
  exit 1
fi
echo "使用 node: $NODE"

echo "[$(date '+%Y-%m-%d %H:%M:%S')] 开始抓取 NIO 数据（轻量 HTTP 版，无需浏览器）..."
"$NODE" scraper/nio_http.js

echo "[$(date '+%Y-%m-%d %H:%M:%S')] 开始抓取全国分省换电站数据..."
"$NODE" scraper/nio_province.js

echo "[$(date '+%Y-%m-%d %H:%M:%S')] 开始聚合指标..."
"$NODE" aggregate/agg.js

echo "[$(date '+%Y-%m-%d %H:%M:%S')] 开始聚合分省指标..."
"$NODE" aggregate/province_agg.js

echo "[$(date '+%Y-%m-%d %H:%M:%S')] 完成。updated data/dashboard.json + data/province_dashboard.json"
