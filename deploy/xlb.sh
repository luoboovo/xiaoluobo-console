#!/usr/bin/env bash
# 小萝卜机器人 · 服务器管理脚本（Ubuntu / Debian / CentOS / OpenCloudOS 都能用，需要 root）
#   bash xlb.sh setup          第一次：装 Node 22 和 pm2、装依赖、设开机自启
#   bash xlb.sh update         上传新代码后：重装依赖、重启所有账号
#   bash xlb.sh add <账号名>    加一个账号（自动分端口，从 3201 开始）
#   bash xlb.sh remove <账号名> 停掉一个账号（数据保留，加回来还能用）
#   bash xlb.sh list           看所有账号和运行状态
#   bash xlb.sh logs <账号名>   看某个账号的输出
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export XLB_DATA_ROOT="${XLB_DATA_ROOT:-/srv/xiaoluobo}"
ACCOUNTS="$XLB_DATA_ROOT/accounts.json"
ECOSYSTEM="$APP_DIR/deploy/ecosystem.config.cjs"
MIRROR="${XLB_NODE_MIRROR:-https://npmmirror.com/mirrors/node}"
REGISTRY="${XLB_NPM_REGISTRY:-https://registry.npmmirror.com}"
export PATH="/usr/local/bin:$PATH"

die() { echo "✗ $*" >&2; exit 1; }
need_root() { [ "$(id -u)" = 0 ] || die "请用 root 运行（前面加 sudo）"; }

node_ok() { command -v node >/dev/null && [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 22 ]; }

install_node() {
  node_ok && { echo "✓ Node $(node -v) 已经装好"; return; }
  local arch
  case "$(uname -m)" in x86_64) arch=x64 ;; aarch64|arm64) arch=arm64 ;; *) die "不支持的 CPU：$(uname -m)" ;; esac
  echo "… 从国内镜像下载 Node 22（$arch）"
  local tmp; tmp="$(mktemp -d)"
  curl -fsSL "$MIRROR/latest-v22.x/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
  local file; file="$(grep -o "node-v22[^ ]*-linux-$arch\.tar\.xz" "$tmp/SHASUMS256.txt" | head -1)"
  [ -n "$file" ] || die "镜像上没找到 Node 22 安装包"
  curl -fSL --progress-bar "$MIRROR/latest-v22.x/$file" -o "$tmp/$file"
  (cd "$tmp" && grep " $file\$" SHASUMS256.txt | sha256sum -c -) || die "Node 安装包校验失败"
  tar -xJf "$tmp/$file" -C /usr/local --strip-components=1 --exclude='*/README.md' --exclude='*/LICENSE' --exclude='*/CHANGELOG.md'
  rm -rf "$tmp"
  node_ok || die "Node 安装失败"
  echo "✓ Node $(node -v)"
}

install_deps() {
  echo "… 安装依赖"
  (cd "$APP_DIR" && npm ci --omit=dev --no-audit --no-fund --registry="$REGISTRY")
}

ensure_accounts() {
  mkdir -p "$XLB_DATA_ROOT"; chmod 700 "$XLB_DATA_ROOT"
  [ -f "$ACCOUNTS" ] || echo '{"accounts":[]}' > "$ACCOUNTS"
}

# 用 node 改 accounts.json（避免 shell 里拼 JSON）
accounts_js() { node -e "$1" "$ACCOUNTS" "${@:2}"; }

cmd_setup() {
  need_root
  install_node
  command -v pm2 >/dev/null || { echo "… 安装 pm2"; npm install -g pm2 --no-audit --no-fund --registry="$REGISTRY"; }
  ensure_accounts
  install_deps
  pm2 startup systemd -u root --hp /root >/dev/null
  pm2 start "$ECOSYSTEM" >/dev/null 2>&1 || true
  pm2 save >/dev/null
  echo "✓ 装好了。下一步：bash $0 add bot1"
}

cmd_update() {
  need_root
  install_deps
  ensure_accounts
  # 先按 accounts.json 把缺的进程补上，再重启全部（重启时会断开几秒，连接的直播间会自动连回去）
  if [ -n "$(cmd_ports)" ]; then
    pm2 start "$ECOSYSTEM" >/dev/null 2>&1 || true
    pm2 restart "$ECOSYSTEM" --update-env
    pm2 save >/dev/null
  fi
  echo "✓ 已更新并重启"
}

cmd_add() {
  need_root
  local name="${1:-}"
  [[ "$name" =~ ^[A-Za-z0-9_-]{1,32}$ ]] || die "账号名只能用英文字母、数字、- 或 _，比如 bot1"
  ensure_accounts
  local port
  port="$(accounts_js '
    const fs=require("fs"),[file,name]=process.argv.slice(1),data=JSON.parse(fs.readFileSync(file,"utf8"));
    if(data.accounts.some(a=>a.name===name)){console.error("这个账号已经有了");process.exit(1);}
    const used=new Set(data.accounts.map(a=>a.port));let port=3201;while(used.has(port))port++;
    data.accounts.push({name,port});fs.writeFileSync(file,JSON.stringify(data,null,2)+"\n");console.log(port);
  ' "$name")" || exit 1
  pm2 start "$ECOSYSTEM" --only "xlb-$name" >/dev/null
  pm2 save >/dev/null
  echo "✓ 加好了：$name → 端口 $port"
  echo "  在自己电脑上运行 xlb.ps1 connect，浏览器打开 http://127.0.0.1:$port 扫码登录"
}

cmd_remove() {
  need_root
  local name="${1:-}"
  [ -n "$name" ] || die "要写账号名"
  accounts_js '
    const fs=require("fs"),[file,name]=process.argv.slice(1),data=JSON.parse(fs.readFileSync(file,"utf8"));
    const next=data.accounts.filter(a=>a.name!==name);
    if(next.length===data.accounts.length){console.error("没有这个账号");process.exit(1);}
    fs.writeFileSync(file,JSON.stringify({...data,accounts:next},null,2)+"\n");
  ' "$name" || exit 1
  pm2 delete "xlb-$name" >/dev/null 2>&1 || true
  pm2 save >/dev/null
  echo "✓ 已停掉 $name（数据还在 $XLB_DATA_ROOT/$name，重新 add 同名账号就能接着用）"
}

cmd_ports() {
  ensure_accounts
  accounts_js 'for(const a of JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).accounts)console.log(a.port)'
}

cmd_list() {
  ensure_accounts
  accounts_js '
    const data=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));
    if(!data.accounts.length)console.log("还没有账号，用 add 加一个");
    for(const a of data.accounts)console.log(`${a.name.padEnd(20)} 端口 ${a.port}`);
  '
  command -v pm2 >/dev/null && pm2 list
}

case "${1:-}" in
  setup) cmd_setup ;;
  update) cmd_update ;;
  add) cmd_add "${2:-}" ;;
  remove) cmd_remove "${2:-}" ;;
  list) cmd_list ;;
  ports) cmd_ports ;;
  logs) [ -n "${2:-}" ] || die "要写账号名"; pm2 logs "xlb-$2" --lines 100 ;;
  *) sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//' ;;
esac
