<p align="center"><img src="docs/logo.jpg" width="200" alt="G2T logo"></p>

# G2T (Gemini to Tailscale)

폰의 Gemini 앱에 말로 요청하면, Tailscale 망 안의 내 머신에서 코딩 에이전트(Claude Code, Codex, Gemini CLI, Copilot 등)와 셸 명령이 실행되는 개인용 브리지입니다. 일반 음성 입력과 Gemini Live 모두에서 동작합니다.

> 비공식 개인 프로젝트입니다. 언급된 제품명은 각 회사의 상표이며, 이 프로젝트는 이들과 관련이 없습니다.

```
Gemini 앱 / Gemini Live
   └▶ Google ─▶ https://<머신>.<tailnet>.ts.net:10000/mcp/<토큰>   (Tailscale Funnel)
                  └▶ 허브 머신: server/g2t-server.mjs  (MCP, Streamable HTTP)
                       ├▶ local: 코딩 에이전트 CLI · 셸 명령 (프로젝트 폴더 기준)
                       └▶ ssh ─▶ 등록한 다른 Tailscale 머신에서 같은 방식으로 실행
```

## 작동 방식
- Gemini의 **맞춤 커넥터(custom MCP app)** 로 등록합니다.
- 실행 요청은 **작업 번호를 바로 돌려줍니다**. 나중에 "결과 알려줘"라고 하면 마지막 출력의 몇 줄을 돌려주고, Gemini가 2~3문장으로 요약해 말해 줍니다.
- 실행 승인은 Gemini의 도구 허용 질문으로 합니다. 위험 명령(`rm -rf /`, `mkfs`, `diskutil erase` 등)은 서버의 차단 목록이 거부합니다.
- 외부 의존성 없는 Node 단일 파일입니다. 설정과 작업 기록은 `~/.g2t/`에 저장됩니다.

### 도구
| 도구 | 역할 |
|---|---|
| `list_actions` | 머신·에이전트·액션 목록 |
| `run_agent` | 코딩 에이전트에게 프로젝트 작업 요청, 작업 번호 즉시 반환 |
| `run_action` | 액션 실행, 작업 번호 즉시 반환 |
| `run_command` | 셸 명령 실행, 작업 번호 즉시 반환 |
| `get_job_result` | 상태·종료 코드·마지막 출력(생략 시 최근 작업) |
| `list_jobs` | 최근 작업 목록 |
| `read_job_log` | 전체 로그 일부 |
| `cancel_job` | 실행 중인 작업 중단 |

## 설치
요구 사항: macOS 또는 Linux(systemd), Node 18+, Tailscale(로그인, Funnel 허용 권한). 선택: 코딩 에이전트 CLI 하나 이상(Claude Code, Codex, Gemini CLI, opencode, Cursor Agent, pi, Grok, Antigravity, Hermes, OpenClaw, Copilot)

터미널에 한 줄을 붙여 넣습니다.
```bash
curl -fsSL https://raw.githubusercontent.com/parkjangwon/g2t/main/install.sh | bash
```
스크립트가 하는 일:
1. 코드를 `~/.g2t/app`에 받습니다.
2. 기본 작업 폴더(`projectsRoot`)를 물어보고, 설치된 코딩 에이전트를 찾아 기본값으로 정한 뒤 `~/.g2t/config.json`을 만듭니다. 비밀 토큰도 이때 생성됩니다.
3. 상시 실행 서비스를 등록합니다. macOS는 launchd, Linux는 `systemd --user`를 씁니다.
4. Tailscale Funnel로 공개 HTTPS 주소를 엽니다(`:10000`).
5. Gemini 커넥터 주소를 출력합니다.

그다음 Gemini 웹(gemini.google.com)에서 설정 → 커넥터 → 맞춤 **+** 를 누르고, 출력된 주소를 넣어 연결합니다. 이어서 나오는 **앱 이름** 칸에는 음성으로 부르기 쉬운 이름을 적습니다(예: 제티). 폰 Gemini 앱에서 이렇게 말해 보세요. "제티로 프로젝트 목록 알려줘"

- 앱 이름은 등록할 때만 정할 수 있습니다. 바꾸려면 커넥터를 삭제하고 다시 추가합니다.
- `config.json`의 `name`과 `aliases`에 같은 이름과 별칭을 적어 두면, 음성 인식이 이름을 조금 다르게 받아 적어도 Gemini가 이 앱으로 알아듣기 쉬워집니다. 예: `"name": "제티", "aliases": ["재티", "제트"]`

- 같은 명령을 다시 실행하면 코드만 업데이트됩니다. 설정과 토큰은 그대로입니다.
- Funnel을 처음 쓰면 출력되는 링크에서 tailnet의 Funnel을 허용한 뒤 다시 실행합니다.
- 옵션은 환경 변수로 줍니다. 예: `curl -fsSL …/install.sh | G2T_PROJECTS_ROOT=~/work G2T_FUNNEL_PORT=8443 bash`

| 변수 | 기본값 | 설명 |
|---|---|---|
| `G2T_PROJECTS_ROOT` | 물어봄(`~/dev/project`) | 기본 작업 폴더 |
| `G2T_AGENT` | 설치된 것 중 첫 번째 | 기본 코딩 에이전트 |
| `G2T_FUNNEL_PORT` | `10000` | Funnel 공개 포트(443·8443·10000) |
| `G2T_NO_FUNNEL` | | `1`이면 Funnel을 설정하지 않음 |
| `G2T_PORT` | `18780` | 로컬 포트(첫 설치 때만) |
| `G2T_HOME` / `G2T_APP_DIR` | `~/.g2t` / `~/.g2t/app` | 설정 위치 / 코드 위치 |

## 머신과 프로젝트 폴더
`~/.g2t/config.json`의 `machines`에 실행 대상을 등록합니다. 머신마다 프로젝트 폴더들이 모여 있는 **기본 작업 폴더(`projectsRoot`)** 를 지정하면, 액션의 `{root}`와 `run_command`의 기본 위치가 그 폴더가 됩니다.

```json
{
  "defaultMachine": "local",
  "sshCommand": "ssh -o BatchMode=yes -o ConnectTimeout=15",
  "machines": {
    "local":  { "description": "허브 Mac",       "projectsRoot": "~/dev/project" },
    "server": { "description": "리눅스 서버",    "projectsRoot": "~/work", "ssh": "me@my-server" },
    "laptop": { "description": "회사 노트북",    "projectsRoot": "~/src",  "ssh": "my-laptop" }
  }
}
```
- Gemini는 `list_actions`로 머신 목록을 보고, "서버에서 ○○ 프로젝트 빌드해줘"처럼 말하면 `machine`을 골라 실행합니다. 생략하면 `defaultMachine`입니다.
- 원격 머신은 허브에서 **비밀번호 없이 SSH 접속**이 되어야 합니다(키 등록, known_hosts). `sshCommand`를 `tailscale ssh`로 바꾸면 Tailscale SSH를 씁니다.
- 원격 명령은 그 머신의 로그인 셸에서 프로젝트 폴더로 `cd`한 뒤 실행되므로, 원격에 설치된 에이전트 CLI도 그대로 쓸 수 있습니다.

설정을 바꾼 뒤에는 서버를 재시작합니다.

## 코딩 에이전트
특정 에이전트에 묶여 있지 않습니다. `config.json`의 `agents`에 **비대화형으로 실행되는 CLI 명령**을 등록하면 무엇이든 쓸 수 있습니다. `{prompt}`에는 셸 이스케이프된 요청이 들어가고, 명령은 프로젝트 폴더에서 실행됩니다.

```json
{
  "defaultAgent": "claude",
  "agents": {
    "claude":   { "description": "Claude Code",      "command": "claude -p {prompt} --permission-mode acceptEdits" },
    "codex":    { "description": "OpenAI Codex CLI", "command": "codex exec --sandbox workspace-write --skip-git-repo-check {prompt}" },
    "gemini":   { "description": "Gemini CLI",       "command": "gemini --approval-mode auto_edit -p {prompt}" },
    "opencode": { "description": "opencode",         "command": "opencode run {prompt}" },
    "cursor-agent": { "description": "Cursor Agent CLI", "command": "cursor-agent -p {prompt} --trust --output-format text" },
    "pi":       { "description": "pi coding agent",  "command": "pi -p {prompt}" },
    "grok":     { "description": "Grok CLI",         "command": "grok --always-approve -p {prompt}" },
    "agy":      { "description": "Antigravity CLI",  "command": "agy --mode accept-edits -p {prompt}" },
    "hermes":   { "description": "Hermes Agent",     "command": "hermes -z {prompt}" },
    "openclaw": { "description": "OpenClaw agent",   "command": "openclaw agent --agent main --message {prompt}" },
    "copilot":  { "description": "GitHub Copilot CLI", "command": "copilot -p {prompt} -s --allow-tool='write'" }
  }
}
```
- "코덱스로 my-app 테스트 고쳐줘"처럼 말하면 Gemini가 `agent`를 고르고, 생략하면 머신의 `defaultAgent`(없으면 전역 `defaultAgent`)를 씁니다.
- `pi`, `grok`은 기본으로 도구 실행을 확인 없이 허용합니다. `openclaw`은 프로젝트 폴더가 아니라 자체 workspace에서 동작합니다.
- 머신마다 설치된 에이전트가 다르면 `machines.<이름>.defaultAgent`로 바꿉니다.
- 새 에이전트(예: aider)는 항목 하나만 추가하면 됩니다. `{"command": "aider --yes-always --message {prompt}"}`
- 서버는 로그인 창 없이 에이전트를 실행하므로 무인 실행용 인증이 필요합니다. 토큰·API 키는 `config.json`의 `env`에 넣으면 작업 실행 환경에 전달됩니다. 예: `claude setup-token`으로 받은 값을 `"env": {"CLAUDE_CODE_OAUTH_TOKEN": "..."}`
- 에이전트별 `timeout`(초)을 줄 수 있습니다. 기본은 `agentTimeoutSec`(1800)입니다.

## 액션
`~/.g2t/actions.json`을 고치면 재시작 없이 바로 반영됩니다. 형식은 [server/actions.default.json](server/actions.default.json)을 참고하세요.
- `{param}` 자리에는 셸 이스케이프된 값이 들어갑니다. `${VAR}` 같은 셸 변수는 그대로 둡니다.
- `{root}`는 실행 머신의 `projectsRoot`로 바뀝니다(이스케이프하지 않음). `workdir`은 `~`를 확장합니다.
- `summary`는 메인 출력을 표준입력으로 받는 요약 명령입니다(예: `tail -n 40`).

## 보안 주의
- 공개 인터넷에 열린 주소로 **내 머신에서 명령이 실행되는 구조**입니다. URL의 토큰이 곧 비밀번호이므로 공유하지 마세요. 토큰을 바꾸려면 `config.json`의 `token`을 지우고 서버를 재시작한 뒤 커넥터를 다시 등록합니다.
- 기본 에이전트 명령은 파일 수정까지만 자동 허용하는 모드입니다. `--dangerously-skip-permissions`, `--yolo` 같은 옵션으로 바꾸면 에이전트가 확인 없이 모든 명령을 실행합니다. 위험을 이해한 경우에만 쓰세요.
- 차단 목록은 보조 장치일 뿐 완전하지 않습니다.

## 운영
```bash
launchctl kickstart -k gui/$(id -u)/io.github.g2t   # 서버 재시작 (macOS)
systemctl --user restart io.github.g2t.service      # 서버 재시작 (Linux)
tail -f ~/.g2t/server.log                           # 호출 로그
tailscale funnel status                             # 공개 주소 확인
```

## License
[MIT](LICENSE)
