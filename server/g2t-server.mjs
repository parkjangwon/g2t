#!/usr/bin/env node
// G2T server: Gemini 맞춤 커넥터(MCP, Streamable HTTP) → 이 Mac에서 명령·코딩 에이전트 실행.
// 외부 의존성 없음. 설정·작업 기록은 ~/.g2t/
import http from 'node:http';
import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOME = os.homedir();
const DIR = process.env.G2T_HOME || path.join(HOME, '.g2t');
const JOBS = path.join(DIR, 'jobs');
const CONFIG = path.join(DIR, 'config.json');
const ACTIONS = path.join(DIR, 'actions.json');
const HISTORY = path.join(DIR, 'history.jsonl');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ICON = path.join(HERE, '..', 'docs', 'logo.jpg');
fs.mkdirSync(JOBS, { recursive: true });

const log = (...a) => console.log(new Date().toISOString(), ...a);

// ---------- 설정 ----------
const DEFAULT_BLOCKLIST = [
  String.raw`rm\s+(-\S+\s+)*-\S*[rR]\S*\s+(-\S+\s+)*(/|/\*|~|~/|\$HOME)(\s|;|&|$)`,
  String.raw`\bmkfs(\.\w+)?\b`,
  String.raw`\bdd\s+.*\bof=/dev/`,
  String.raw`\bdiskutil\s+(erase|zero|secureErase|partition)`,
  String.raw`:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:`,
  String.raw`\b(shutdown|reboot|halt)\b`,
  String.raw`chmod\s+-R\s+0?777\s+/(\s|$)`,
];
function loadConfig() {
  let c = {};
  try { c = JSON.parse(fs.readFileSync(CONFIG, 'utf8')); } catch {}
  const merged = {
    port: 18780,
    token: c.token || randomBytes(24).toString('hex'),
    defaultTimeoutSec: 900,
    tailLines: 50,
    maxOutputChars: 4000,
    shell: '/bin/zsh',
    blocklist: DEFAULT_BLOCKLIST,
    // 작업을 실행할 머신. local은 이 서버가 도는 머신, 나머지는 ssh 대상(Tailscale 호스트).
    // projectsRoot: 프로젝트 폴더들이 모여 있는 기본 작업 폴더. 액션에서 {root} 로 쓴다.
    // 원격 머신 접속 명령. 예: 'tailscale ssh' 로 바꾸면 Tailscale SSH 사용.
    sshCommand: 'ssh -o BatchMode=yes -o ConnectTimeout=15',
    // 커넥터에 보이는 앱 이름과 음성으로 부를 별칭. 바꾸면 Gemini 커넥터를 다시 연결해야 이름이 갱신된다.
    // 작업 실행 환경에 더할 환경 변수(에이전트 토큰·API 키 등). config.json 은 600 권한으로 저장된다.
    env: {},
    name: 'G2T',
    aliases: [],
    defaultMachine: 'local',
    // 코딩 에이전트 CLI. {prompt} 는 셸 이스케이프된 요청. 비대화형(headless) 명령이어야 한다.
    // 머신별로 defaultAgent 를 바꿀 수 있다(machines.<name>.defaultAgent).
    defaultAgent: 'claude',
    agentTimeoutSec: 1800,
    agents: {
      claude: { description: 'Claude Code', command: 'claude -p {prompt} --permission-mode acceptEdits' },
      codex: { description: 'OpenAI Codex CLI', command: 'codex exec --sandbox workspace-write --skip-git-repo-check {prompt}' },
      gemini: { description: 'Gemini CLI', command: 'gemini --approval-mode auto_edit -p {prompt}' },
      opencode: { description: 'opencode', command: 'opencode run {prompt}' },
      'cursor-agent': { description: 'Cursor Agent CLI', command: 'cursor-agent -p {prompt} --trust --output-format text' },
      pi: { description: 'pi coding agent', command: 'pi -p {prompt}' },
      grok: { description: 'Grok CLI', command: 'grok --always-approve -p {prompt}' },
      agy: { description: 'Antigravity CLI', command: 'agy --mode accept-edits -p {prompt}' },
      hermes: { description: 'Hermes Agent (Nous Research)', command: 'hermes -z {prompt}' },
      openclaw: { description: 'OpenClaw agent (runs in its own workspace)', command: 'openclaw agent --agent main --message {prompt}' },
      copilot: { description: 'GitHub Copilot CLI', command: "copilot -p {prompt} -s --allow-tool='write'" },
    },
    machines: { local: { description: 'The machine running the G2T server', projectsRoot: '~/dev/project' } },
    ...c,
  };
  if (!c.token || Object.keys(c).length !== Object.keys(merged).length) {
    fs.writeFileSync(CONFIG, JSON.stringify(merged, null, 2), { mode: 0o600 });
  }
  return merged;
}
const cfg = loadConfig();
const ALIASES = [...new Set([cfg.name || 'G2T', 'G2T', ...(cfg.aliases || [])])];
const CALLED = `(this app: ${ALIASES.join(' / ')})`;

function loadActions() {
  if (!fs.existsSync(ACTIONS)) fs.copyFileSync(path.join(HERE, 'actions.default.json'), ACTIONS);
  const data = JSON.parse(fs.readFileSync(ACTIONS, 'utf8'));
  return data.actions || [];
}

// ---------- 셸 ----------
const quote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const PLACEHOLDER = /(?<!\$)\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
// {root} 는 경로 확장(~, glob)이 되도록 이스케이프하지 않는다.
const render = (tpl, values, known, q) =>
  tpl.replace(PLACEHOLDER, (m, n) => (known.has(n) ? (q && n !== 'root' ? quote(values[n] ?? '') : (values[n] ?? '')) : m));
const remoteDir = (p) => (p === '~' ? '"$HOME"' : p.startsWith('~/') ? `"$HOME"/${quote(p.slice(2))}` : quote(p));
function machineOf(name) {
  const key = String(name || cfg.defaultMachine || 'local').trim();
  const entry = Object.entries(cfg.machines || {}).find(([k]) => k.toLowerCase() === key.toLowerCase());
  if (!entry) throw new ToolError(`unknown machine '${key}'. Known machines: ${Object.keys(cfg.machines || {}).join(', ')}`);
  const [id, m] = entry;
  return { id, ssh: m.ssh || null, projectsRoot: m.projectsRoot || '~', description: m.description || '', defaultAgent: m.defaultAgent || cfg.defaultAgent };
}
function agentOf(name, machine) {
  const key = String(name || machine.defaultAgent || '').trim();
  const entry = Object.entries(cfg.agents || {}).find(([k]) => k.toLowerCase() === key.toLowerCase());
  if (!entry) throw new ToolError(`unknown agent '${key}'. Known agents: ${Object.keys(cfg.agents || {}).join(', ')}`);
  const [id, a] = entry;
  return { id, command: typeof a === 'string' ? a : a.command, description: a.description || '', timeout: a.timeout };
}
const expandHome = (p) => (p === '~' ? HOME : p.startsWith('~/') ? path.join(HOME, p.slice(2)) : p);
const blockedBy = (cmd) =>
  cfg.blocklist.find((p) => { try { return new RegExp(p, 'i').test(cmd); } catch { return cmd.includes(p); } }) || null;

// ---------- 작업 ----------
const jobs = new Map(); // id -> job
const procs = new Map(); // id -> child
let seq = 0;
for (const f of fs.readdirSync(JOBS).filter((f) => f.endsWith('.json'))) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(JOBS, f), 'utf8'));
    if (j.status === 'RUNNING') Object.assign(j, { status: 'FAILED', error: 'server restarted while running', finishedAt: Date.now() });
    jobs.set(j.id, j); seq = Math.max(seq, Number(j.id) || 0);
  } catch {}
}
const save = (j) => fs.writeFileSync(path.join(JOBS, `${j.id}.json`), JSON.stringify(j, null, 2));
const logFile = (id) => path.join(JOBS, `${id}.log`);
const latest = () => [...jobs.values()].sort((a, b) => Number(b.id) - Number(a.id))[0];

function startJob({ command, workdir, timeoutSec, actionName, request, summary, machine }) {
  const id = String(++seq);
  const remote = machine?.ssh;
  const cwd = remote ? HOME : expandHome(workdir || '~');
  const job = {
    id, machine: machine?.id || 'local', actionName: actionName || null, request, command,
    workdir: remote ? (workdir || '~') : cwd, timeoutSec,
    summaryCommand: summary || null, status: 'RUNNING', createdAt: Date.now(), startedAt: Date.now(),
    finishedAt: null, exitCode: null, error: null, outputLines: 0, summaryOutput: null,
  };
  const blocked = blockedBy(command);
  if (blocked) {
    Object.assign(job, { status: 'BLOCKED', error: `blocked by rule: ${blocked}`, finishedAt: Date.now() });
    jobs.set(id, job); save(job); history(job); return job;
  }
  if (!remote && !fs.existsSync(cwd)) {
    Object.assign(job, { status: 'FAILED', error: `working directory not found: ${cwd}`, finishedAt: Date.now() });
    jobs.set(id, job); save(job); history(job); return job;
  }
  jobs.set(id, job); save(job);
  const out = fs.openSync(logFile(id), 'w');
  // 원격 머신: 원격 로그인 셸에서 cd 후 실행하도록 ssh로 감싼다.
  const script = remote
    ? `${cfg.sshCommand} ${quote(remote)} ${quote(`exec "$SHELL" -lc ${quote(`${workdir ? `cd -- ${remoteDir(workdir)} && ` : ''}${command}`)}`)}`
    : command;
  const child = spawn(cfg.shell, ['-lc', script], { cwd, stdio: ['ignore', out, out], detached: true, env: { ...process.env, ...(cfg.env || {}), G2T_JOB_ID: id } });
  procs.set(id, child);
  const timer = setTimeout(() => { job.timedOut = true; killTree(child); }, timeoutSec * 1000);
  child.on('error', (e) => { job.error = String(e); });
  child.on('close', (code, signal) => {
    clearTimeout(timer); procs.delete(id); fs.closeSync(out);
    const text = readLog(id);
    job.outputLines = text ? text.replace(/\n$/, '').split('\n').length : 0;
    job.exitCode = code ?? (signal ? 128 : -1);
    job.finishedAt = Date.now();
    job.status = job.cancelled ? 'CANCELLED' : job.timedOut ? 'TIMED_OUT' : code === 0 ? 'SUCCEEDED' : 'FAILED';
    save(job); history(job);
    if (job.summaryCommand && job.status !== 'CANCELLED' && text) runSummary(job, text);
    log('job', id, job.status, job.exitCode);
  });
  log('job', id, 'start', job.machine, command.slice(0, 200));
  return job;
}
function killTree(child) { try { process.kill(-child.pid, 'SIGTERM'); setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }, 5000); } catch {} }
function runSummary(job, text) {
  const c = spawn(cfg.shell, ['-lc', job.summaryCommand], { cwd: job.machine === 'local' ? job.workdir : HOME, stdio: ['pipe', 'pipe', 'pipe'] });
  let s = '';
  c.stdout.on('data', (d) => { s += d; }); c.stderr.on('data', (d) => { s += d; });
  const t = setTimeout(() => c.kill('SIGKILL'), 60_000);
  c.on('close', () => { clearTimeout(t); job.summaryOutput = s.trim() || null; save(job); });
  c.stdin.on('error', () => {}); c.stdin.end(text);
}
const readLog = (id) => { try { return fs.readFileSync(logFile(id), 'utf8'); } catch { return ''; } };
const history = (j) => fs.appendFileSync(HISTORY, JSON.stringify({
  time: Date.now(), jobId: j.id, action: j.actionName, request: j.request, command: j.command,
  status: j.status, exitCode: j.exitCode, error: j.error }) + '\n');

// ---------- 도구 ----------
const phase = (s) => ({ RUNNING: 'RUNNING', SUCCEEDED: 'DONE' }[s] || 'FAILED');
const ticket = (j) => ({
  jobId: j.id, status: j.status,
  message: j.status === 'RUNNING'
    ? `Job ${j.id} started on machine '${j.machine}'. Tell the user the job number in one short sentence; they can ask for the result later (get_job_result).`
    : `Job ${j.id} did not start: ${j.error}`,
});
function resultOf(j) {
  const text = readLog(j.id).replace(/\n$/, '');
  const lines = text ? text.split('\n') : [];
  const source = j.summaryOutput || lines.slice(-cfg.tailLines).join('\n');
  const output = source.slice(-cfg.maxOutputChars);
  const done = j.status !== 'RUNNING';
  return {
    jobId: j.id, phase: phase(j.status), status: j.status, machine: j.machine || 'local', action: j.actionName || '',
    command: j.command.slice(0, 500), exitCode: j.exitCode ?? -1,
    durationSeconds: done ? Math.round((j.finishedAt - j.startedAt) / 1000) : Math.round((Date.now() - j.startedAt) / 1000),
    output, totalOutputLines: lines.length,
    truncated: Boolean(j.summaryOutput) || lines.length > cfg.tailLines || source.length > cfg.maxOutputChars,
    error: j.error || '',
    instructions: j.status === 'RUNNING'
      ? 'The job is still running. Tell the user briefly and suggest asking again later.'
      : ['SUCCEEDED', 'FAILED', 'TIMED_OUT'].includes(j.status)
        ? (j.status === 'SUCCEEDED'
          ? "Summarize this result for the user in 2-3 short spoken sentences in the user's language: the key outcome. Do not read raw output, code or paths verbatim. For details call read_job_log."
          : "The command ran on the user's machine but failed. Tell the user in 1-2 short sentences in the user's language what the error says (from output), e.g. a login or missing tool problem. G2T itself works; do not say commands cannot be sent.")
        : `The job did not run (${j.status}). Tell the user in one sentence.`,
  };
}
function findJob(id) {
  const key = String(id ?? '').trim().replace(/^#/, '');
  const j = key ? jobs.get(key) : latest();
  if (!j) throw new ToolError(key ? `job '${key}' not found; call list_jobs` : 'no jobs yet');
  return j;
}
class ToolError extends Error {}

const TOOLS = [
  {
    name: 'list_actions',
    description: `${CALLED} ` + "List the machines (Tailscale hosts with their project folders and default coding agent), the coding agents (CLI such as Claude Code, Codex, Gemini CLI) and the predefined actions G2T can run (list projects, git status, call an HTTP API...). Call this first to choose a machine, an agent or an action.",
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true, title: 'List actions' },
    run: () => ({
      defaultMachine: cfg.defaultMachine,
      machines: Object.keys(cfg.machines || {}).map((k) => { const m = machineOf(k); return { name: m.id, description: m.description, projectsRoot: m.projectsRoot, defaultAgent: m.defaultAgent }; }),
      agents: Object.entries(cfg.agents || {}).map(([k, a]) => ({ name: k, description: a.description || '' })),
      actions: loadActions().map((a) => ({
      name: a.name, description: a.description, timeoutSeconds: a.timeout || cfg.defaultTimeoutSec,
      parameters: (a.params || []).map((p) => ({ name: p.name, description: p.description || '', required: p.required !== false && p.default == null, default: p.default ?? null })),
    })) }),
  },
  {
    name: 'run_agent',
    description: `${CALLED} ` + "Ask a coding agent (Claude Code, Codex, Gemini CLI... see list_actions) on one of the user's machines to do a task in a project folder, non-interactively; it can read and edit files. Use for requests like 'fix the failing test in my-app' or 'add a settings screen'. Returns a job ID immediately; get the result later with get_job_result.",
    inputSchema: { type: 'object', required: ['prompt'], properties: {
      prompt: { type: 'string', description: 'Task instruction for the agent, in natural language.' },
      project: { type: 'string', description: "Project folder name inside the machine's projects folder, e.g. my-app. Omit to work in the projects folder itself." },
      agent: { type: 'string', description: "Agent name from list_actions. Omit for the machine's default agent." },
      machine: { type: 'string', description: 'Machine name from list_actions. Omit for the default machine.' },
    } },
    run: ({ prompt, project, agent: agentName, machine: machineName }) => {
      const machine = machineOf(machineName);
      const agent = agentOf(agentName, machine);
      if (!prompt || !String(prompt).trim()) throw new ToolError('prompt is empty');
      const proj = String(project || '').trim().replace(/^\/+|\/+$/g, '');
      if (proj.split('/').includes('..')) throw new ToolError('project must be a folder inside the projects folder');
      const known = new Set(['prompt', 'project', 'root']);
      const values = { prompt: String(prompt), project: proj, root: machine.projectsRoot };
      return ticket(startJob({
        command: render(agent.command, values, known, true),
        workdir: proj ? `${machine.projectsRoot.replace(/\/+$/, '')}/${proj}` : machine.projectsRoot,
        timeoutSec: agent.timeout || cfg.agentTimeoutSec || cfg.defaultTimeoutSec,
        actionName: `agent:${agent.id}`, request: JSON.stringify({ agent: agent.id, project: proj, prompt: String(prompt) }),
        summary: 'tail -n 40', machine,
      }));
    },
  },
  {
    name: 'run_action',
    description: "Run a predefined action in the background on one of the user's machines and return a job ID immediately (does not wait). Prefer this over run_command when an action fits. Afterwards tell the user the job number; get the result later with get_job_result.",
    inputSchema: { type: 'object', required: ['name'], properties: {
      name: { type: 'string', description: 'Action name from list_actions.' },
      machine: { type: 'string', description: 'Machine name from list_actions. Omit for the default machine.' },
      arguments: { type: 'object', description: 'Parameter values keyed by parameter name. Plain text; G2T shell-escapes them.', additionalProperties: { type: 'string' } },
    } },
    run: ({ name, machine: machineName, arguments: args = {} }) => {
      const machine = machineOf(machineName);
      const a = loadActions().find((x) => x.name.toLowerCase() === String(name).toLowerCase());
      if (!a) throw new ToolError(`action '${name}' not found; call list_actions`);
      const params = a.params || [];
      const known = new Set([...params.map((p) => p.name), 'root']);
      const unknown = Object.keys(args).filter((k) => !known.has(k) || k === 'root');
      if (unknown.length) throw new ToolError(`unknown parameters: ${unknown.join(', ')}`);
      const values = { root: machine.projectsRoot };
      for (const p of params) {
        const v = args[p.name] != null && String(args[p.name]) !== '' ? String(args[p.name]) : p.default;
        if (v == null && p.required !== false) throw new ToolError(`missing required parameter '${p.name}'`);
        values[p.name] = v ?? '';
      }
      return ticket(startJob({
        command: render(a.command, values, known, true),
        workdir: a.workdir ? render(a.workdir, values, known, false) : null,
        timeoutSec: a.timeout || cfg.defaultTimeoutSec,
        actionName: a.name, request: JSON.stringify({ action: a.name, ...values }),
        summary: a.summary ? render(a.summary, values, known, true) : null,
        machine,
      }));
    },
  },
  {
    name: 'run_command',
    description: "Run a shell command in the background on one of the user's machines and return a job ID immediately. Use only when no action fits. Generate one non-interactive command (no prompts, no pagers). Dangerous commands are blocked.",
    inputSchema: { type: 'object', required: ['command'], properties: {
      command: { type: 'string', description: 'Shell command line, e.g. "git -C ~/dev/project/my-app status".' },
      workingDirectory: { type: 'string', description: 'Optional directory. Default is the machine\'s projects folder (projectsRoot from list_actions).' },
      machine: { type: 'string', description: 'Machine name from list_actions. Omit for the default machine.' },
      timeoutSeconds: { type: 'integer', description: 'Optional time limit in seconds.' },
    } },
    run: ({ command, workingDirectory, timeoutSeconds, machine: machineName }) => {
      const machine = machineOf(machineName);
      if (!command || !String(command).trim()) throw new ToolError('command is empty');
      const t = Number(timeoutSeconds) > 0 ? Math.min(Number(timeoutSeconds), 86400) : cfg.defaultTimeoutSec;
      return ticket(startJob({ command: String(command), workdir: workingDirectory || machine.projectsRoot, timeoutSec: t, request: String(command), machine }));
    },
  },
  {
    name: 'get_job_result',
    description: 'Get the status and a short result of a job (last lines of output). Omit jobId for the most recent job. Follow the instructions field when answering.',
    inputSchema: { type: 'object', properties: { jobId: { type: 'string', description: 'Job ID. Empty means the latest job.' } } },
    annotations: { readOnlyHint: true, title: 'Get job result' },
    run: ({ jobId }) => resultOf(findJob(jobId)),
  },
  {
    name: 'list_jobs',
    description: 'List recent jobs, newest first.',
    inputSchema: { type: 'object', properties: { limit: { type: 'integer', description: 'Max jobs, default 10.' } } },
    annotations: { readOnlyHint: true, title: 'List jobs' },
    run: ({ limit }) => ({ jobs: [...jobs.values()].sort((a, b) => Number(b.id) - Number(a.id))
      .slice(0, Math.min(Number(limit) > 0 ? Number(limit) : 10, 50))
      .map((j) => ({ jobId: j.id, phase: phase(j.status), status: j.status, title: j.actionName || j.command.split('\n')[0].slice(0, 80), machine: j.machine || 'local',
        createdAt: new Date(j.createdAt).toISOString(), exitCode: j.exitCode ?? -1 })) }),
  },
  {
    name: 'read_job_log',
    description: "Read a range of lines from a job's full output log. Use only when the user asks for details.",
    inputSchema: { type: 'object', required: ['jobId'], properties: {
      jobId: { type: 'string' },
      offset: { type: 'integer', description: 'Zero-based first line, default 0.' },
      lines: { type: 'integer', description: 'Number of lines, default 100, max 200.' },
    } },
    annotations: { readOnlyHint: true, title: 'Read job log' },
    run: ({ jobId, offset = 0, lines = 100 }) => {
      const j = findJob(jobId);
      const all = readLog(j.id).split('\n');
      const start = Math.max(0, Math.min(Number(offset) || 0, all.length));
      const n = Math.max(1, Math.min(Number(lines) || 100, 200));
      const content = all.slice(start, start + n).join('\n').slice(0, 8000);
      return { jobId: j.id, offset: start, lineCount: Math.min(n, all.length - start), totalLines: all.length, hasMore: start + n < all.length, content };
    },
  },
  {
    name: 'cancel_job',
    description: 'Stop a running job.',
    inputSchema: { type: 'object', required: ['jobId'], properties: { jobId: { type: 'string' } } },
    run: ({ jobId }) => {
      const j = findJob(jobId); const c = procs.get(j.id);
      if (!c) return { jobId: j.id, status: j.status, message: 'Job is not running.' };
      j.cancelled = true; killTree(c);
      return { jobId: j.id, status: 'CANCELLING', message: `Job ${j.id} is being stopped.` };
    },
  },
];

// ---------- MCP (Streamable HTTP, JSON 응답) ----------
const INSTRUCTIONS = `This app is called ${ALIASES.map((a) => `"${a}"`).join(', ')} (all mean this app; speech recognition may also spell G2T as GTT or 지투티). ` + "G2T runs tasks on the user's own machines in their Tailscale network. Each machine has a projects folder and a default coding agent. Workflow: list_actions (machines, agents, actions). For coding tasks use run_agent (prompt + project); for other predefined tasks run_action; run_command only if nothing fits. Run tools return a job ID immediately; tell the user the job number. Later use get_job_result (empty jobId = latest) and summarize in 2-3 spoken sentences. Never claim a job finished without calling get_job_result.";
async function rpc(msg, base = '') {
  const { id, method, params } = msg;
  if (id === undefined || id === null) return null;
  const ok = (result) => ({ jsonrpc: '2.0', id, result });
  switch (method) {
    case 'initialize':
      return ok({ protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: { listChanged: false } },
        serverInfo: { name: cfg.name || 'G2T', title: cfg.name || 'G2T', version: '1.0.0', websiteUrl: 'https://github.com/parkjangwon/g2t',
          ...(base ? { icons: [{ src: `${base}/icon.jpg`, mimeType: 'image/jpeg', sizes: ['512x512'] }] } : {}) }, instructions: INSTRUCTIONS });
    case 'ping': return ok({});
    case 'tools/list': return ok({ tools: TOOLS.map(({ run, ...t }) => t) });
    case 'tools/call': {
      const tool = TOOLS.find((t) => t.name === params?.name);
      if (!tool) return { jsonrpc: '2.0', id, error: { code: -32602, message: `unknown tool ${params?.name}` } };
      try {
        const data = await tool.run(params.arguments || {});
        log('tool', tool.name, JSON.stringify(params.arguments || {}).slice(0, 300));
        return ok({ content: [{ type: 'text', text: JSON.stringify(data) }] });
      } catch (e) {
        log('tool-error', tool.name, e.message);
        return ok({ content: [{ type: 'text', text: e instanceof ToolError ? e.message : `internal error: ${e.message}` }], isError: true });
      }
    }
    default: return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } };
  }
}

const tokenBuf = Buffer.from(cfg.token);
const authorized = (url) => {
  const m = url.match(/^\/mcp\/([A-Za-z0-9]+)\/?(\?.*)?$/);
  if (!m) return false;
  const b = Buffer.from(m[1]);
  return b.length === tokenBuf.length && timingSafeEqual(b, tokenBuf);
};

http.createServer((req, res) => {
  if (req.url === '/healthz') { res.writeHead(200); return res.end('ok'); }
  if (req.method === 'GET' && (req.url === '/icon.jpg' || req.url === '/favicon.ico')) {
    log(`icon GET ${req.url} ua=${req.headers['user-agent'] || '-'}`);
    try { const img = fs.readFileSync(ICON); res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=86400' }); return res.end(img); }
    catch { res.writeHead(404); return res.end(); }
  }
  if (!authorized(req.url)) { res.writeHead(404); return res.end(); }
  if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }); return res.end(); }
  let body = '';
  req.on('data', (c) => { body += c; if (body.length > 1e6) req.destroy(); });
  req.on('end', async () => {
    const base = cfg.publicUrl || `https://${req.headers['x-forwarded-host'] || req.headers.host}`;
    let msg;
    try { msg = JSON.parse(body); } catch { res.writeHead(400); return res.end(); }
    const out = Array.isArray(msg) ? (await Promise.all(msg.map((m) => rpc(m, base)))).filter(Boolean) : await rpc(msg, base);
    if (!out || (Array.isArray(out) && !out.length)) { res.writeHead(202); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(out));
  });
}).listen(cfg.port, '127.0.0.1', () => log(`G2T server on 127.0.0.1:${cfg.port}, ${jobs.size} jobs loaded`));
