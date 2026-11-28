#!/usr/bin/env bash
# G2T 설치·업데이트 스크립트 (macOS: launchd, Linux: systemd --user)
#   curl -fsSL https://raw.githubusercontent.com/parkjangwon/g2t/main/install.sh | bash
# 다시 실행하면 코드만 업데이트하고 설정(~/.g2t/config.json, 토큰)은 그대로 둡니다.
#
# 환경 변수(선택):
#   G2T_PROJECTS_ROOT  프로젝트 폴더들이 모인 기본 작업 폴더 (기본: 물어봄, 엔터 시 ~/dev/project)
#   G2T_AGENT          기본 코딩 에이전트 claude|codex|gemini|opencode|cursor-agent|pi|grok|agy|hermes|openclaw|copilot (기본: 설치된 것 중 첫 번째)
#   G2T_PORT           로컬 포트 (기본 18780, 첫 설치 때만 적용)
#   G2T_FUNNEL_PORT    Funnel 공개 포트 443|8443|10000 (기본 10000)
#   G2T_NO_FUNNEL=1    Funnel 설정 건너뛰기
#   G2T_APP_DIR        코드 설치 위치 (기본 ~/.g2t/app)
#   G2T_HOME           설정·작업 기록 위치 (기본 ~/.g2t)
#   G2T_LABEL          서비스 이름 (기본 io.github.g2t)
#   G2T_REPO / G2T_BRANCH  소스 저장소 (기본 parkjangwon/g2t, main)
set -euo pipefail

REPO="${G2T_REPO:-parkjangwon/g2t}"
BRANCH="${G2T_BRANCH:-main}"
G2T_HOME="${G2T_HOME:-$HOME/.g2t}"
APP_DIR="${G2T_APP_DIR:-$G2T_HOME/app}"
LABEL="${G2T_LABEL:-io.github.g2t}"
FUNNEL_PORT="${G2T_FUNNEL_PORT:-10000}"
CONFIG="$G2T_HOME/config.json"

say()  { printf '\033[1;36m▶\033[0m %s\n' "$*"; }
ok()   { printf '\033[1;32m✓\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31m✗\033[0m %s\n' "$*" >&2; exit 1; }

OS="$(uname -s)"
case "$OS" in Darwin|Linux) ;; *) die "지원하지 않는 OS: $OS (macOS, Linux만 지원)";; esac

# ---------- 요구 사항 ----------
NODE="$(command -v node || true)"
[ -n "$NODE" ] || die "Node.js 18+ 가 필요합니다. (macOS: brew install node)"
NODE_MAJOR="$("$NODE" -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 18 ] || die "Node.js 18+ 가 필요합니다. 현재: $("$NODE" -v)"
ok "Node $("$NODE" -v) ($NODE)"

TS="$(command -v tailscale || true)"
if [ -z "$TS" ] && [ -x /Applications/Tailscale.app/Contents/MacOS/Tailscale ]; then
  TS=/Applications/Tailscale.app/Contents/MacOS/Tailscale
fi
if [ -z "$TS" ]; then
  [ "${G2T_NO_FUNNEL:-}" = 1 ] || die "tailscale CLI를 찾지 못했습니다. Tailscale을 설치·로그인하거나 G2T_NO_FUNNEL=1 로 실행하세요."
else
  ok "Tailscale ($TS)"
fi
# 설치된 코딩 에이전트 CLI 감지 (이름:실행파일)
AGENT="${G2T_AGENT:-}"; FOUND=""
for pair in claude:claude codex:codex gemini:gemini opencode:opencode cursor-agent:cursor-agent pi:pi grok:grok agy:agy hermes:hermes openclaw:openclaw copilot:copilot; do
  if command -v "${pair#*:}" >/dev/null 2>&1; then FOUND="$FOUND ${pair%%:*}"; [ -n "$AGENT" ] || AGENT="${pair%%:*}"; fi
done
if [ -n "$FOUND" ]; then ok "코딩 에이전트:$FOUND (기본: $AGENT)"; else warn "코딩 에이전트 CLI(claude, codex, gemini, cursor-agent, copilot 등)를 찾지 못했습니다. 셸 명령·액션만 쓸 수 있습니다."; fi
AGENT="${AGENT:-claude}"

# ---------- 코드 받기 ----------
mkdir -p "$G2T_HOME"
if [ -d "$APP_DIR/.git" ] && command -v git >/dev/null 2>&1; then
  say "코드 업데이트: $APP_DIR"
  git -C "$APP_DIR" fetch -q origin "$BRANCH"
  git -C "$APP_DIR" checkout -q -B "$BRANCH" "origin/$BRANCH"
elif command -v git >/dev/null 2>&1; then
  say "코드 받기: github.com/$REPO → $APP_DIR"
  rm -rf "$APP_DIR"
  git clone -q --depth 1 -b "$BRANCH" "https://github.com/$REPO.git" "$APP_DIR"
else
  say "코드 받기(tarball): github.com/$REPO → $APP_DIR"
  rm -rf "$APP_DIR"; mkdir -p "$APP_DIR"
  curl -fsSL "https://codeload.github.com/$REPO/tar.gz/refs/heads/$BRANCH" | tar -xz -C "$APP_DIR" --strip-components 1
fi
SERVER="$APP_DIR/server/g2t-server.mjs"
[ -f "$SERVER" ] || die "서버 파일이 없습니다: $SERVER"
ok "코드 준비됨"

# ---------- 첫 설정 ----------
if [ ! -f "$CONFIG" ]; then
  ROOT="${G2T_PROJECTS_ROOT:-}"
  if [ -z "$ROOT" ] && [ -r /dev/tty ]; then
    printf '프로젝트 폴더들이 모여 있는 기본 작업 폴더 [~/dev/project]: ' > /dev/tty
    read -r ROOT < /dev/tty || true
  fi
  ROOT="${ROOT:-~/dev/project}"
  G2T_ROOT="$ROOT" G2T_AG="$AGENT" G2T_P="${G2T_PORT:-18780}" G2T_SH="${SHELL:-/bin/sh}" "$NODE" -e '
    const fs = require("fs");
    const c = { port: Number(process.env.G2T_P), shell: process.env.G2T_SH, defaultAgent: process.env.G2T_AG,
      machines: { local: { description: "The machine running the G2T server", projectsRoot: process.env.G2T_ROOT } } };
    fs.writeFileSync(process.argv[1], JSON.stringify(c, null, 2), { mode: 0o600 });' "$CONFIG"
  ok "설정 생성: $CONFIG (projectsRoot: $ROOT)"
else
  ok "기존 설정 유지: $CONFIG"
fi

# ---------- 서비스 등록 ----------
SVC_PATH="$(dirname "$NODE"):$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
if [ "$OS" = Darwin ]; then
  PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
  mkdir -p "$(dirname "$PLIST")"
  cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$NODE</string><string>$SERVER</string></array>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>$SVC_PATH</string>
    <key>SHELL</key><string>${SHELL:-/bin/zsh}</string>
    <key>G2T_HOME</key><string>$G2T_HOME</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$G2T_HOME/server.log</string>
  <key>StandardErrorPath</key><string>$G2T_HOME/server.log</string>
</dict></plist>
EOF
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$PLIST"
  RESTART="launchctl kickstart -k gui/\$(id -u)/$LABEL"
else
  command -v systemctl >/dev/null 2>&1 || die "systemd가 없습니다. 직접 실행하세요: G2T_HOME=$G2T_HOME $NODE $SERVER"
  UNIT_DIR="$HOME/.config/systemd/user"; mkdir -p "$UNIT_DIR"
  cat > "$UNIT_DIR/$LABEL.service" <<EOF
[Unit]
Description=G2T server
After=network-online.target

[Service]
ExecStart=$NODE $SERVER
Environment=PATH=$SVC_PATH
Environment=SHELL=${SHELL:-/bin/sh}
Environment=G2T_HOME=$G2T_HOME
Restart=always
StandardOutput=append:$G2T_HOME/server.log
StandardError=append:$G2T_HOME/server.log

[Install]
WantedBy=default.target
EOF
  systemctl --user daemon-reload
  systemctl --user enable -q "$LABEL.service"
  systemctl --user restart "$LABEL.service"
  command -v loginctl >/dev/null 2>&1 && loginctl enable-linger "$USER" 2>/dev/null || true
  RESTART="systemctl --user restart $LABEL.service"
fi

# ---------- 기동 확인 ----------
PORT=""; TOKEN=""
for _ in $(seq 1 20); do
  sleep 0.5
  if [ -f "$CONFIG" ]; then
    PORT="$("$NODE" -p 'require(process.argv[1]).port' "$CONFIG" 2>/dev/null || true)"
    TOKEN="$("$NODE" -p 'require(process.argv[1]).token || ""' "$CONFIG" 2>/dev/null || true)"
  fi
  [ -n "$PORT" ] && [ -n "$TOKEN" ] && curl -fsS "http://127.0.0.1:$PORT/healthz" >/dev/null 2>&1 && break
  PORT=""
done
[ -n "$PORT" ] || die "서버가 뜨지 않았습니다. 로그 확인: tail -50 $G2T_HOME/server.log"
ok "서버 실행 중: 127.0.0.1:$PORT ($LABEL)"

# ---------- Funnel ----------
URL=""
if [ "${G2T_NO_FUNNEL:-}" != 1 ]; then
  DNS="$("$TS" status --json 2>/dev/null | "$NODE" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).Self.DNSName.replace(/\.$/,""))}catch{}})')"
  [ -n "$DNS" ] || die "Tailscale에 로그인되어 있지 않습니다. tailscale up 후 다시 실행하세요."
  say "Funnel 설정: https://$DNS:$FUNNEL_PORT → 127.0.0.1:$PORT"
  if "$TS" funnel --bg --yes "--https=$FUNNEL_PORT" "http://127.0.0.1:$PORT"; then
    ok "Funnel 켜짐"
  else
    warn "Funnel 설정에 실패했습니다. 위에 나온 링크에서 tailnet의 Funnel을 허용한 뒤 install.sh를 다시 실행하세요."
  fi
  URL="https://$DNS:$FUNNEL_PORT/mcp/$TOKEN"
fi

# ---------- 안내 ----------
echo
ok "설치 완료"
if [ -n "$URL" ]; then
  echo
  echo "  Gemini 커넥터 주소 (비밀번호처럼 다루세요):"
  echo "    $URL"
  echo
  echo "  gemini.google.com → 설정 → 커넥터 → 맞춤 + 에 위 주소를 넣고 연결하세요."
else
  echo "  로컬 주소: http://127.0.0.1:$PORT/mcp/$TOKEN"
fi
cat <<EOF

  설정:    $CONFIG   (머신·projectsRoot, 바꾸면 재시작)
  액션:    $G2T_HOME/actions.json
  로그:    tail -f $G2T_HOME/server.log
  재시작:  $RESTART
  업데이트: install.sh 를 다시 실행
EOF
