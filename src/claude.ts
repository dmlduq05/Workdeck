import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import express from 'express';
import type { Router, Response } from 'express';
import { query, listSessions, getSessionMessages, getSessionInfo, renameSession, deleteSession } from '@anthropic-ai/claude-agent-sdk';
import type { Query, PermissionResult, PermissionMode, SDKMessage, SDKUserMessage, EffortLevel, ModelInfo, SlashCommand, HookCallbackMatcher, HookEvent, PreToolUseHookInput } from '@anthropic-ai/claude-agent-sdk';
import { config, isMac, isWin, machine } from './config.ts';
import { sessionTokens } from './session-tokens.ts';
import { audit } from './audit.ts';
import { notify } from './push.ts';
import { getPrefs } from './prefs.ts';
import { recordRateLimit, usageSummary, planUsage } from './usage.ts';
import { sessionChanges, sessionChangeDiff } from './changes.ts';
import { forgetSessionIcon } from './session-icons.ts';

// 세션 하나당 Claude Code 프로세스 하나를 띄워 두고(스트리밍 입력), 메시지를 계속 넣는다.
// PC 의 Claude Code 처럼 작업 중에도 다음 메시지를 보낼 수 있고(대기열), 중단(interrupt)도 된다.
type Run = {
  id: string;
  sessionId?: string;
  cwd: string;
  prompt: string; // 첫 메시지 (목록 제목용)
  q: Query;
  input: Inbox;
  startedAt: number;
  model?: string;
  effort?: EffortLevel;
  busy: boolean;
  lastActive: number;
  // 작업 중에 온 메시지. Claude Code 에 바로 넘기지 않고 서버가 들고 있다가 턴이 끝나면 하나씩 보낸다 (그 전에는 취소·수정 가능).
  queue: { id: string; text: string; at?: number }[];
  abort: AbortController;
  lastMsgAt: number; // Claude Code 에서 마지막으로 뭔가 온 시각 (멈춤 감지용)
  lastSent?: { text: string; at: number }; // 마지막으로 Claude Code 에 넘긴 메시지
  turnSeenAt?: number; // Claude Code 가 받은 메시지를 처리하기 시작한 시각(stream_event·assistant). 그 전에는 기록 파일에 아직 없을 수 있다
  stuckNotified?: boolean;
  restarting?: boolean;
  ctxWarned?: number; // 대화 길이 경고 단계 (1: 500k, 2: 800k)
  // 진행 표시(activity): 이번 턴 시작 시각 · 낸 토큰 · 지금 하는 일 — PowerShell 의 "✻ … (12s · ↓ 1.2k tokens)" 처럼
  turnAt?: number;
  outBase?: number; // 이번 턴에서 끝난 메시지들의 출력 토큰 합
  outMsg?: number; // 지금 메시지의 출력 토큰
  thinkTokens?: number;
  act?: Activity;
  actSent?: number;
  actTimer?: NodeJS.Timeout | null;
  blockName?: string; // 지금 쓰는 도구 호출의 이름 (content_block_start)
  blockBytes?: number;
  thinkTail?: string;
};

// 지금 하는 일 — thinking(생각) · writing(답 쓰기) · tool_input(도구 호출 쓰는 중) · tool_run(도구 실행 중) · sub(서브에이전트) · busy(그 밖)
type Activity = { kind: 'thinking' | 'writing' | 'tool_input' | 'tool_run' | 'sub' | 'busy'; name?: string; text?: string; bytes?: number; secs?: number; desc?: string; tools?: number };
const ACT_MS = 300; // 같은 종류는 이보다 자주 보내지 않는다 (종류가 바뀌면 바로)

// 오래 아무것도 안 오면 멈춘 것으로 보고 알린다 (긴 빌드·테스트도 있으니 넉넉히)
const STUCK_NOTICE_MS = 20 * 60_000;

// query() 에 넘기는 입력 흐름. push 한 메시지를 Claude Code 가 차례로 가져간다.
class Inbox implements AsyncIterable<SDKUserMessage> {
  private items: SDKUserMessage[] = [];
  private wake: (() => void) | null = null;
  private closed = false;
  push(text: string, priority?: 'now' | 'next' | 'later') {
    this.items.push({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, ...(priority ? { priority } : {}) });
    this.wake?.();
  }
  end() {
    this.closed = true;
    this.wake?.();
  }
  async *[Symbol.asyncIterator]() {
    for (;;) {
      while (this.items.length) yield this.items.shift()!;
      if (this.closed) return;
      await new Promise<void>((r) => (this.wake = r));
      this.wake = null;
    }
  }
}

// 마지막 활동 뒤 이 시간이 지나면 프로세스를 닫는다 (다음 메시지 때 이어서 다시 띄움).
const IDLE_CLOSE_MS = 20 * 60_000;

type Pending = {
  runId: string;
  toolName: string;
  resolve: (r: PermissionResult) => void;
  input: Record<string, unknown>;
  suggestions?: unknown[];
  event: Record<string, unknown>;
};

// PC 에서 돌고 있는 Claude Code 프로세스는 ~/.claude/sessions/<pid>.json 에 자기 상태를 기록한다.
type RegistryEntry = {
  pid: number;
  sessionId: string;
  cwd: string;
  name?: string;
  status?: string;
  entrypoint?: string;
  startedAt?: number;
  updatedAt?: number;
  bridgeSessionId?: string;
};

const runs = new Map<string, Run>();
const pending = new Map<string, Pending>();
// 자동 업데이트(update.ts)가 확인한다: 이 서버가 띄운 Claude 가 일하는 중이거나 승인·질문을 기다리는 세션 수
export const busyRunCount = () => [...runs.values()].filter((r) => r.busy || [...pending.values()].some((p) => p.runId === r.id)).length;
const clients = new Set<Response>();
const registryDir = path.join(os.homedir(), '.claude', 'sessions');
const uploadDir = path.join(config.dataDir, 'uploads');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_UPLOAD = 2 * 1024 ** 3;
const UPLOAD_KEEP_DAYS = 7;
const EFFORTS: EffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max'];

// 첨부 파일은 날짜 폴더째로 보관하다가 7일이 지나면 지운다.
/* ---------- 대화 속 이미지 ---------- */
// 도구 결과(Read 로 본 그림 등)와 기록 속 이미지는 base64 로 들어 있다. 한 번만 디스크에 풀어 두고 짧은 주소로 보낸다.
// (기록을 통째로 보내면 이미지 많은 세션은 수십 MB 가 되므로, 폰에는 주소만 간다)
const imgDir = path.join(config.dataDir, 'imgcache');
const IMG_EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };

function stashImage(src: { type?: string; media_type?: string; data?: string }) {
  if (src?.type !== 'base64' || !src.data) return null;
  const ext = IMG_EXT[String(src.media_type)] ?? 'png';
  const name = crypto.createHash('sha1').update(src.data).digest('hex').slice(0, 20) + '.' + ext;
  const file = path.join(imgDir, name);
  if (!fs.existsSync(file)) {
    fs.mkdirSync(imgDir, { recursive: true });
    fs.writeFileSync(file, Buffer.from(src.data, 'base64'));
  }
  return '/api/claude/img/' + name;
}

// 메시지 내용의 이미지 블록을 { type: 'image', url } 로 바꾼다 (도구 결과 안쪽까지)
function slimBlocks(blocks: unknown): unknown {
  if (!Array.isArray(blocks)) return blocks;
  return blocks.map((b) => {
    if (b?.type === 'image') return { type: 'image', url: stashImage(b.source) };
    if (b?.type === 'tool_result' && Array.isArray(b.content)) return { ...b, content: slimBlocks(b.content) };
    return b;
  });
}
function slimMessage<T>(m: T): T {
  const content = (m as { message?: { content?: unknown } }).message?.content;
  if (!Array.isArray(content)) return m;
  return { ...m, message: { ...(m as { message: object }).message, content: slimBlocks(content) } } as T;
}

function cleanImgCache() {
  const cutoff = Date.now() - 30 * 86_400_000;
  for (const f of fs.existsSync(imgDir) ? fs.readdirSync(imgDir) : []) {
    const p = path.join(imgDir, f);
    const st = fs.statSync(p, { throwIfNoEntry: false });
    if (st && st.atimeMs < cutoff && st.mtimeMs < cutoff) fs.rmSync(p, { force: true });
  }
}

function cleanUploads() {
  cleanImgCache();
  const cutoff = Date.now() - UPLOAD_KEEP_DAYS * 86_400_000;
  const days = fs.existsSync(uploadDir) ? fs.readdirSync(uploadDir, { withFileTypes: true }) : [];
  for (const d of days) {
    const m = d.name.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!d.isDirectory() || !m) continue;
    // 그날이 끝난 시각부터 7일을 센다 (밤늦게 올린 파일이 6일 만에 지워지지 않게).
    const end = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1).getTime();
    if (end < cutoff) {
      fs.rmSync(path.join(uploadDir, d.name), { recursive: true, force: true });
      audit('upload_cleanup', { day: d.name });
    }
  }
}

// 고를 수 있는 모델 목록은 Claude Code 에게 직접 물어본다 (API 호출 없이 1초 안쪽). 서버가 켜져 있는 동안 캐시한다.
let infoCache: Promise<{ models: ModelInfo[]; commands: SlashCommand[] }> | null = null;
let infoAt = 0;
function sdkInfo() {
  // 명령 목록(스킬 포함)은 바뀔 수 있으니 10분마다 새로 묻는다.
  if (Date.now() - infoAt > 10 * 60_000) infoCache = null;
  infoCache ??= (async () => {
    infoAt = Date.now();
    const abort = new AbortController();
    const idle = async function* () {
      await new Promise(() => {});
    };
    const q = query({ prompt: idle(), options: { abortController: abort, cwd: config.defaultCwd } });
    try {
      const [models, commands] = await Promise.all([q.supportedModels(), q.supportedCommands().catch(() => [] as SlashCommand[])]);
      return { models, commands };
    } finally {
      abort.abort();
    }
  })().catch((e) => {
    infoCache = null;
    throw e;
  });
  return infoCache;
}
const supportedModels = () => sdkInfo().then((i) => i.models);

// 알림 본문용: 마크다운 기호를 걷어 내고 한두 줄로 줄인다.
// 앱에서 연 세션에만 알려 주는 이모티콘 (public/emoticons 의 그림 + emoticons.json 설명). 터미널 세션은 모른다.
// 실행할 때마다 폴더를 읽으므로 그림을 추가하면 다음 세션부터 바로 쓴다.
function emoticonList() {
  const dir = path.join(config.publicDir, 'emoticons');
  let desc: Record<string, string> = {};
  try {
    desc = JSON.parse(fs.readFileSync(path.join(dir, 'emoticons.json'), 'utf8'));
  } catch {}
  try {
    // emoticons.json 에 적힌 순서를 먼저, 설명이 없는 새 그림은 뒤에
    const names = fs
      .readdirSync(dir)
      .filter((f) => /^[a-z0-9_-]+\.png$/.test(f))
      .map((f) => f.slice(0, -4));
    const order = Object.keys(desc);
    names.sort((a, b) => (order.indexOf(a) + 1 || 999) - (order.indexOf(b) + 1 || 999));
    return names.map((name) => ({ name, desc: desc[name] ?? '' }));
  } catch {
    return [];
  }
}

function emoticonPrompt() {
  const items = emoticonList();
  if (!items.length) return '';
  const list = items.map((e) => `${e.name}${e.desc ? ` (${e.desc})` : ''}`).join(', ');
  return (
    '\n\n이 앱에서는 감정 표현 이모티콘을 쓸 수 있다: 답변에 [emo:이름] 을 적으면 그 자리에 그림으로 보인다. ' +
    '주황 픽셀 Claude 스티커다. 그 순간에 어울리는 것을 고른다. ' +
    '한 답변에 많아야 하나, 자연스러운 순간에만 쓴다 (작업 완료 축하, 인사, 고마움·응원 등). 평범한 답변이나 오류·실패 보고에는 쓰지 않는다. ' +
    '답변 맨 끝이나 맨 앞에 한 줄로 단독으로 두면 크게 보인다. ' +
    '사용자도 메시지에 [emo:이름] 을 보낼 수 있다 (카톡 이모티콘처럼). 그것은 사용자의 감정 표현이니 그 뜻대로 받아들여 자연스럽게 반응한다. ' +
    '사용할 수 있는 이름: ' +
    list
  );
}

function plain(text: string, max = 140) {
  const t = text
    .replace(/```[\s\S]*?```/g, ' [코드] ')
    .replace(/\[(?:share|post):\s*([^\]\n]+?)\s*\]/g, ' 📎 $1 ')
    .replace(/\[emo:\s*[\w-]+\s*\]/g, ' ')
    .replace(/[*_#>`|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}

// 폰에서 온 파일 이름을 Windows 경로에 안전한 이름으로 바꾼다 (폴더 구분자·예약 문자 제거).
function safeName(name: string) {
  const n = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^[.\s]+|[.\s]+$/g, '').slice(-120);
  return n || 'file';
}

// 사용자 요청으로 폰에서 여는 세션은 항상 승인 없이(bypassPermissions) 실행한다.
// 이 경우 서버를 지키는 것은 Tailscale + 패스키 두 겹뿐이다.
const MODE: PermissionMode = 'bypassPermissions';

// 이벤트마다 번호를 붙이고 최근 것을 남겨 둔다. 폰이 앱을 내렸다 오면(iOS 는 그동안 연결을 얼린다)
// 마지막으로 받은 번호 뒤의 이벤트를 다시 보내 준다. 서버가 다시 켜졌으면 BOOT 가 달라 통째로 다시 받게 한다.
const BOOT = crypto.randomUUID().slice(0, 8);
let seq = 0;
const backlog: { id: number; at: number; data: string }[] = [];
const BACKLOG_MAX = 5000;
const BACKLOG_MS = 30 * 60 * 1000;

export function broadcast(event: Record<string, unknown>) {
  const id = ++seq;
  const data = `id: ${id}\ndata: ${JSON.stringify(event)}\n\n`;
  backlog.push({ id, at: Date.now(), data });
  while (backlog.length > BACKLOG_MAX || (backlog.length && Date.now() - backlog[0].at > BACKLOG_MS)) backlog.shift();
  for (const c of clients) c.write(data);
}

function isAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function terminalSessions(): Promise<RegistryEntry[]> {
  const files = await fs.promises.readdir(registryDir).catch(() => [] as string[]);
  const list: RegistryEntry[] = [];
  for (const f of files) {
    if (!f.endsWith('.json')) continue;
    try {
      const s = JSON.parse(await fs.promises.readFile(path.join(registryDir, f), 'utf8')) as RegistryEntry;
      // 비정상 종료한 프로세스의 파일이 남아 있을 수 있으므로 살아 있는 것만 센다.
      if (s.sessionId && Number.isInteger(s.pid) && isAlive(s.pid)) list.push(s);
    } catch {}
  }
  return list;
}

/* ---------- "내가 연 세션" 가려내기 ---------- */
// 세션 목록에는 claude -p 나 다른 프로그램이 자동으로 만든 세션도 섞여 있다.
// 사람이 연 것만 보여 준다: 터미널/IDE 에서 연 대화형 세션(entrypoint=cli, claude-*) + 이 앱에서 시작하거나 이어간 세션.
const projectsDir = path.join(os.homedir(), '.claude', 'projects');
const ownFile = path.join(config.dataDir, 'own-sessions.json');
const own = new Set<string>(
  (() => {
    try {
      return JSON.parse(fs.readFileSync(ownFile, 'utf8')) as string[];
    } catch {
      return [];
    }
  })(),
);
function markOwn(id?: string) {
  if (!id || own.has(id)) return;
  own.add(id);
  fs.writeFile(ownFile, JSON.stringify([...own]), () => {});
}

let fileIndex = new Map<string, string>(); // sessionId -> jsonl 경로
let indexedAt = 0;
function sessionFile(id: string) {
  if (!fileIndex.has(id) && Date.now() - indexedAt > 10_000) {
    indexedAt = Date.now();
    const next = new Map<string, string>();
    for (const dir of fs.existsSync(projectsDir) ? fs.readdirSync(projectsDir) : []) {
      let files: string[] = [];
      try {
        files = fs.readdirSync(path.join(projectsDir, dir));
      } catch {}
      for (const name of files) if (name.endsWith('.jsonl')) next.set(name.slice(0, -6), path.join(projectsDir, dir, name));
    }
    fileIndex = next;
  }
  return fileIndex.get(id);
}

// 기록 파일 앞부분에 남는 entrypoint 로 누가 열었는지 안다. 한 번 정해지면 바뀌지 않으므로 캐시한다.
const entryCache = new Map<string, string>();
function entrypointOf(id: string) {
  const hit = entryCache.get(id);
  if (hit !== undefined) return hit;
  const file = sessionFile(id);
  let ep = '';
  if (file) {
    try {
      const fd = fs.openSync(file, 'r');
      const buf = Buffer.alloc(64 * 1024);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      fs.closeSync(fd);
      ep = buf.toString('utf8', 0, n).match(/"entrypoint":"([^"]+)"/)?.[1] ?? '';
    } catch {}
  }
  entryCache.set(id, ep);
  return ep;
}

// 목록에 보여 줄 마지막 답변 한 줄. 기록 파일 끝 64KB 에서 찾고, 파일 크기·수정 시각이 같으면 캐시를 쓴다.
const lastReplyCache = new Map<string, { key: string; text: string }>();
function lastReplyOf(id: string) {
  const file = sessionFile(id);
  if (!file) return '';
  try {
    const st = fs.statSync(file);
    const key = st.size + ':' + st.mtimeMs;
    const hit = lastReplyCache.get(id);
    if (hit?.key === key) return hit.text;
    const len = Math.min(st.size, 64 * 1024);
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, st.size - len);
    fs.closeSync(fd);
    const lines = buf.toString('utf8').split('\n');
    let text = '';
    for (let i = lines.length - 1; i >= 0 && !text; i--) {
      if (!lines[i].includes('"type":"assistant"')) continue;
      try {
        const m = JSON.parse(lines[i]);
        const parts = Array.isArray(m.message?.content) ? m.message.content : [];
        text = parts
          .filter((p: { type: string }) => p.type === 'text')
          .map((p: { text: string }) => p.text)
          .join(' ');
      } catch {} // 잘려서 시작한 첫 줄 등
    }
    text = plain(text, 90);
    lastReplyCache.set(id, { key, text });
    if (lastReplyCache.size > 500) lastReplyCache.delete(lastReplyCache.keys().next().value!);
    return text;
  } catch {
    return '';
  }
}

const humanEntry = (ep: string) => ep === 'cli' || ep.startsWith('claude-');
// 기록에 entrypoint 가 없는 아주 오래된 세션은 사람이 연 것으로 본다.
const isMine = (id: string) => own.has(id) || humanEntry(entrypointOf(id)) || entrypointOf(id) === '';

// 이 기능을 넣기 전에 폰에서 연 세션도 찾아 둔다: 감사 로그의 실행 기록(이어간 세션 ID, 첫 메시지)과 맞춰 본다.
async function backfillOwn() {
  let lines: string[] = [];
  try {
    lines = fs.readFileSync(path.join(config.dataDir, 'audit.log'), 'utf8').split('\n');
  } catch {
    return;
  }
  const prompts: string[] = [];
  for (const l of lines) {
    if (!l.includes('"claude_run"')) continue;
    try {
      const e = JSON.parse(l) as { resume?: string; fork?: boolean; prompt?: string };
      if (e.resume && !e.fork) markOwn(e.resume);
      if (e.prompt) prompts.push(e.prompt.slice(0, 120));
    } catch {}
  }
  if (!prompts.length) return;
  for (const s of await listSessions()) {
    if (own.has(s.sessionId) || entrypointOf(s.sessionId) !== 'sdk-ts' || !s.firstPrompt) continue;
    const first = s.firstPrompt.slice(0, 120);
    if (prompts.some((p) => p.startsWith(first.slice(0, 60)) || first.startsWith(p.slice(0, 60)))) markOwn(s.sessionId);
  }
}

// 전체 세션 목록은 몇 초 캐시한다 (목록·검색·더 보기가 함께 씀).
let allCache: { at: number; list: Awaited<ReturnType<typeof listSessions>> } | null = null;
async function mySessions() {
  if (!allCache || Date.now() - allCache.at > 8000) allCache = { at: Date.now(), list: await listSessions() };
  return allCache.list.filter((s) => isMine(s.sessionId));
}

// 대화 기록은 파일을 통째로 읽어 파싱하므로, 파일이 바뀌지 않았으면(크기·수정 시각) 메모리에 둔 것을 쓴다.
type Messages = Awaited<ReturnType<typeof getSessionMessages>>;
const msgCache = new Map<string, { key: string; all: Messages; used: number }>();

// /compact 를 하면 기록 파일에 "경계" 가 생기고 메시지 사슬이 끊긴다 (parentUuid: null). SDK 의 getSessionMessages 는
// 마지막 경계 뒤만 돌려주므로, 그대로 쓰면 정리 직후 대화가 새 세션처럼 텅 빈다.
// 경계 앞의 지난 대화는 파일 순서대로 읽어 붙이고(파일은 덧붙이기만 하므로 순서가 맞다), 경계마다 구분선을 넣는다.
// 지난 부분은 새 경계가 생길 때만 바뀌므로 마지막 경계 위치로 캐시한다.
const olderCache = new Map<string, { at: number; msgs: Messages }>();
function olderSegments(id: string, file: string): Messages {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const lastBoundary = text.lastIndexOf('"subtype":"compact_boundary"');
  if (lastBoundary < 0) return [];
  const cut = text.lastIndexOf('\n', lastBoundary) + 1; // 마지막 경계 줄의 시작
  const hit = olderCache.get(id);
  if (hit?.at === cut) return hit.msgs;
  const msgs: Messages = [];
  for (const line of text.slice(0, cut).split('\n')) {
    if (!line) continue;
    let e: { type?: string; subtype?: string; uuid?: string; isSidechain?: boolean; isMeta?: boolean; message?: unknown; timestamp?: string };
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e.isSidechain || !e.uuid) continue;
    if (e.type === 'system' && e.subtype === 'compact_boundary') {
      msgs.push({ type: 'system', uuid: e.uuid, session_id: id, message: { subtype: 'compact_boundary' }, parent_tool_use_id: null } as unknown as Messages[number]);
    } else if ((e.type === 'user' || e.type === 'assistant') && !e.isMeta && e.message) {
      msgs.push({ type: e.type, uuid: e.uuid, session_id: id, message: e.message, parent_tool_use_id: null } as unknown as Messages[number]);
    }
  }
  // 마지막 경계 (지금 대화가 시작되는 곳)
  msgs.push({ type: 'system', uuid: 'compact-' + cut, session_id: id, message: { subtype: 'compact_boundary' }, parent_tool_use_id: null } as unknown as Messages[number]);
  olderCache.set(id, { at: cut, msgs });
  if (olderCache.size > 10) olderCache.delete(olderCache.keys().next().value!);
  return msgs;
}
// 메시지 시각: SDK 메시지에는 시각이 없어서 기록 파일에서 uuid → timestamp 를 뽑는다 (화면의 날짜 구분선·보낸 시각·턴 걸린 시간).
// 줄마다 맨 위 단계에 `"uuid":"…","timestamp":"…"` 가 붙어 있다 → JSON 파싱 없이 바이트 검색만.
// 파일은 덧붙이기만 하므로 지난번에 읽은 곳부터 이어서 읽는다 (workdeck 실측: 160MB 첫 읽기 ~0.2s).
const tsCache = new Map<string, { file: string; size: number; map: Map<string, number> }>();
const TS_KEY = Buffer.from('"uuid":"');
const TS_MID = '","timestamp":"';
const TS_OVERLAP = 128; // 청크 경계에 걸친 항목을 놓치지 않게 겹쳐 읽는 길이
function timestampsOf(id: string, file: string) {
  const st = fs.statSync(file, { throwIfNoEntry: false });
  if (!st) return null;
  let hit = tsCache.get(id);
  if (!hit || hit.file !== file || st.size < hit.size) hit = { file, size: 0, map: new Map() };
  if (st.size > hit.size) {
    let fd: number | null = null;
    try {
      fd = fs.openSync(file, 'r');
      const buf = Buffer.alloc(8 * 1024 * 1024);
      let pos = Math.max(0, hit.size - TS_OVERLAP);
      while (pos < st.size) {
        const n = fs.readSync(fd, buf, 0, Math.min(buf.length, st.size - pos), pos);
        if (!n) break;
        const view = buf.subarray(0, n);
        for (let i = view.indexOf(TS_KEY); i >= 0; i = view.indexOf(TS_KEY, i + 8)) {
          const u = i + TS_KEY.length;
          if (u + 36 + TS_MID.length + 30 > n) break; // 잘린 항목은 다음 청크(겹침)에서
          if (view.toString('latin1', u + 36, u + 36 + TS_MID.length) !== TS_MID) continue;
          const t0 = u + 36 + TS_MID.length;
          const end = view.indexOf(34, t0); // "
          if (end < 0 || end - t0 > 40) continue;
          const ms = Date.parse(view.toString('latin1', t0, end));
          if (ms) hit.map.set(view.toString('latin1', u, u + 36), ms);
        }
        if (pos + n >= st.size) break;
        pos += n - TS_OVERLAP;
      }
      hit.size = st.size;
    } catch {
      return hit.map;
    } finally {
      if (fd != null) fs.closeSync(fd);
    }
  }
  tsCache.delete(id);
  tsCache.set(id, hit); // 최근에 쓴 것을 뒤로 (오래된 것부터 비움)
  if (tsCache.size > 20) tsCache.delete(tsCache.keys().next().value!);
  return hit.map;
}

async function cachedMessages(id: string) {
  const file = sessionFile(id);
  const st = file ? fs.statSync(file, { throwIfNoEntry: false }) : undefined;
  const key = st ? `${st.size}:${st.mtimeMs}` : '';
  const hit = msgCache.get(id);
  if (hit && key && hit.key === key) {
    hit.used = Date.now();
    return hit.all;
  }
  const ts = file ? timestampsOf(id, file) : null;
  // ts: 메시지 시각(ms). 화면이 보낸 시각·날짜 구분선·턴 걸린 시간에 쓴다.
  const withTs = <T,>(m: T) => {
    const u = (m as { uuid?: string }).uuid;
    const t = u ? ts?.get(u) : undefined;
    return t ? { ...m, ts: t } : m;
  };
  const all = [...(file ? olderSegments(id, file) : []), ...(await getSessionMessages(id))].map((m) => withTs(slimMessage(m)));
  if (key) {
    msgCache.set(id, { key, all, used: Date.now() });
    // 오래 안 본 세션부터 비운다 (최대 20개).
    if (msgCache.size > 20) {
      const oldest = [...msgCache.entries()].sort((a, b) => a[1].used - b[1].used)[0];
      msgCache.delete(oldest[0]);
    }
  }
  return all;
}

// 목록을 자주 새로 고치므로 세션 제목은 잠깐 캐시한다.
const titleCache = new Map<string, { at: number; title?: string }>();
// 같은 보내기(clientId) 거르기 (/send)
const SEND_DEDUP_MS = 120_000;
const recentSends = new Map<string, { at: number; job: Promise<Record<string, unknown>> }>();
async function sessionTitle(id: string) {
  const c = titleCache.get(id);
  if (c && Date.now() - c.at < 30_000) return c.title;
  const info = await getSessionInfo(id).catch(() => undefined);
  const title = info?.customTitle || info?.summary || info?.firstPrompt;
  titleCache.set(id, { at: Date.now(), title });
  return title;
}

// 목록 순서(화면)는 "마지막으로 일을 시작했거나 끝낸 때" = max(turnAt, doneAt) (workdeck 에서 가져옴).
// doneAt: 세션마다 마지막으로 턴을 끝낸 시각 (앱 실행은 result, PC 터미널은 작업 중 → 대기로 바뀐 때)
// turnAt: 마지막으로 일을 시작한 시각 (앱 실행은 쉬다가 작업 중이 된 때 — runTurnAt, PC 터미널은 watchTerminals)
// 서버를 다시 켜면 비어 있고, 그때는 화면이 대화 파일 시각(쉬는 세션)이나 시작 시각(작업 중)을 쓴다.
const doneAt = new Map<string, number>();
const turnStartAt = new Map<string, number>();
const runTurnAt = new Map<string, number>(); // runId -> 이번(마지막) 턴을 시작한 때

// 지금 열려 있는 세션: 이 서버가 띄운 실행(remote) + PC 터미널 등에서 열린 Claude Code(terminal).
async function liveSessions() {
  const remote = [...runs.values()].map((run) => ({
    source: 'remote',
    runId: run.id,
    sessionId: run.sessionId,
    cwd: run.cwd,
    status: [...pending.values()].some((p) => p.runId === run.id) ? 'waiting' : run.busy ? 'busy' : 'idle',
    startedAt: run.startedAt,
    turnAt: runTurnAt.get(run.id),
    doneAt: run.sessionId ? doneAt.get(run.sessionId) : undefined,
    title: run.prompt.slice(0, 80),
    // 이번 턴이 몇 ms 째인지 (진행 표시의 걸린 시간 — 기기 시계와 상관없이)
    turnMs: run.busy && run.turnAt ? Date.now() - run.turnAt : undefined,
    // 대기열(아직 Claude 에게 안 넘긴 메시지): 기록에 없어서 화면이 대화를 다시 그리거나 다른 기기에서 열면 몰랐다 → 화면이 맞춘다(syncQueue)
    queue: run.queue.map((x) => ({ id: x.id, text: x.text.slice(0, 20_000), at: x.at })),
    // 넘겼지만 Claude Code 가 아직 처리를 시작하지 않은 메시지 — 세션을 새로 띄우는 동안(5~15초) 기록 파일에 아직 없다
    sending: run.lastSent && !(run.turnSeenAt! >= run.lastSent.at) ? { text: run.lastSent.text.slice(0, 20_000), at: run.lastSent.at } : undefined,
  }));
  for (const r of remote) if (r.sessionId) r.title = (await sessionTitle(r.sessionId)) || r.title;
  const ours = new Set(remote.map((x) => x.sessionId));
  const terminal = await Promise.all(
    (await terminalSessions())
      .filter((s) => !ours.has(s.sessionId) && (own.has(s.sessionId) || humanEntry(String(s.entrypoint ?? ''))))
      .map(async (s) => ({
        source: 'terminal',
        pid: s.pid,
        sessionId: s.sessionId,
        cwd: s.cwd,
        status: s.status ?? 'unknown',
        entrypoint: s.entrypoint,
        startedAt: s.startedAt,
        updatedAt: s.updatedAt,
        turnAt: turnStartAt.get(s.sessionId),
        doneAt: doneAt.get(s.sessionId),
        bridgeSessionId: s.bridgeSessionId,
        title: (await sessionTitle(s.sessionId)) || s.name,
      })),
  );
  return [...remote, ...terminal];
}

// 멈춘 실행 되살리기: Claude Code 프로세스를 끄고, 같은 세션을 새로 이어서 연다.
// 처리되지 않은 마지막 메시지와 대기열 메시지는 새 실행으로 다시 보낸다 (대기열 ID 를 그대로 써서 폰의 대기 표시도 이어진다).
async function restartStuck(run: Run) {
  if (run.restarting) return;
  run.restarting = true;
  const resend: { id?: string; text: string }[] = [];
  if (run.lastSent && run.lastSent.at >= run.lastMsgAt) resend.push({ text: run.lastSent.text }); // 보냈는데 아무 반응이 없던 것
  broadcast({ type: 'notice', runId: run.id, sessionId: run.sessionId, text: '응답이 없어 세션을 다시 여는 중입니다…' });
  run.abort.abort(); // Claude Code 프로세스 종료
  run.input.end();
  for (let i = 0; i < 40 && runs.has(run.id); i++) await new Promise((r) => setTimeout(r, 250));
  // 대기열은 프로세스가 끝난 뒤에 가져간다: 다시 여는 사이에 보낸 메시지(예: /compact)도 이 대기열에 들어와 있다
  resend.push(...run.queue);
  run.queue = [];
  runs.delete(run.id);
  audit('claude_restart_stuck', { runId: run.id, sessionId: run.sessionId, resend: resend.length });
  if (!resend.length || !run.sessionId) return;
  // 그 사이 사용자가 보낸 메시지로 같은 세션이 벌써 새로 열렸으면, 거기 대기열 뒤에 붙인다 (한 세션에 실행 두 개 금지)
  const other = [...runs.values()].find((x) => x.sessionId === run.sessionId);
  if (other) {
    other.queue.push(...resend.map((x) => ({ id: x.id ?? crypto.randomUUID().slice(0, 8), text: x.text })));
    broadcast({ type: 'notice', runId: other.id, sessionId: run.sessionId, text: `보내지 못한 메시지 ${resend.length}개를 이어서 보냅니다.` });
    if (!other.busy) turnEnded(other);
    return;
  }
  const [first, ...rest] = resend;
  try {
    const newId = await startRun(first.text, run.cwd, run.sessionId, false, run.model, run.effort);
    const nr = runs.get(newId);
    broadcast({ type: 'notice', runId: newId, sessionId: run.sessionId, text: `보내지 못한 메시지 ${resend.length}개를 다시 보냅니다.` });
    if (first.id) broadcast({ type: 'queue_sent', runId: newId, sessionId: run.sessionId, qid: first.id });
    if (nr) nr.queue.push(...rest.map((x) => ({ id: x.id ?? crypto.randomUUID().slice(0, 8), text: x.text })));
  } catch (e) {
    broadcast({ type: 'error', runId: run.id, message: '세션을 다시 열지 못했습니다: ' + String(e) });
  }
}

// 한 턴이 끝났을 때: 대기열에 메시지가 있으면 다음 것을 보낸다.
function turnEnded(run: Run) {
  const next = run.queue.shift();
  if (!next) return setBusy(run, false);
  run.input.push(next.text);
  run.lastSent = { text: next.text, at: Date.now() };
  run.lastActive = Date.now();
  newTurn(run); // 대기열의 다음 메시지 = 새 턴 (작업 중이 이어지므로 setBusy 를 안 거침)
  // text: 그 대기 말풍선을 못 그린 화면(알림을 놓친 기기)이 보낸 글을 그릴 수 있게
  broadcast({ type: 'queue_sent', runId: run.id, sessionId: run.sessionId, qid: next.id, text: next.text });
}

function newTurn(run: Run) {
  Object.assign(run, { turnAt: Date.now(), outBase: 0, outMsg: 0, thinkTokens: 0, act: undefined, thinkTail: '' });
}

function setBusy(run: Run, busy: boolean) {
  run.lastActive = Date.now();
  if (run.busy === busy) return;
  run.busy = busy;
  if (busy) {
    runTurnAt.set(run.id, Date.now());
    newTurn(run);
  }
  else if (run.actTimer) {
    clearTimeout(run.actTimer);
    run.actTimer = null;
  }
  broadcast({ type: 'run_state', runId: run.id, sessionId: run.sessionId, busy });
}

// 진행 표시 보내기: 종류·이름이 바뀌면 바로, 같은 것(생각 글·쓴 바이트·초)은 ACT_MS 마다 마지막 것만
function activity(run: Run, a: Activity) {
  const changed = !run.act || run.act.kind !== a.kind || run.act.name !== a.name;
  run.act = a;
  const send = () => {
    run.actTimer = null;
    run.actSent = Date.now();
    if (!run.busy || !run.act) return;
    broadcast({
      type: 'activity',
      runId: run.id,
      sessionId: run.sessionId,
      ...run.act,
      since: Date.now() - (run.turnAt ?? Date.now()), // 이번 턴이 몇 ms 째인지 (기기 시계와 상관없이)
      tokens: (run.outBase ?? 0) + (run.outMsg ?? 0) || run.thinkTokens || 0,
    });
  };
  if (changed || !run.actSent || Date.now() - run.actSent >= ACT_MS) {
    if (run.actTimer) clearTimeout(run.actTimer);
    send();
  } else if (!run.actTimer) run.actTimer = setTimeout(send, ACT_MS - (Date.now() - run.actSent));
}

const shortArg = (input: Record<string, unknown> | undefined) => {
  const i = input ?? {};
  const v = i.description ?? i.command ?? i.file_path ?? i.pattern ?? i.query ?? i.url ?? i.path ?? '';
  const t = String(v).replace(/\s+/g, ' ').trim();
  return t.length > 60 ? t.slice(0, 57) + '…' : t;
};

function forward(runId: string, msg: SDKMessage) {
  const run = runs.get(runId);
  if (run) {
    run.lastMsgAt = Date.now();
    run.stuckNotified = false;
    // 대화가 너무 길어지면(이미지가 많으면 특히) 요청이 아주 느려지거나 멈춘다. 미리 /compact 를 권한다.
    if (msg.type === 'assistant' && msg.message.usage) {
      const u = msg.message.usage;
      const ctx = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
      const level = ctx >= 800_000 ? 2 : ctx >= 500_000 ? 1 : 0;
      if (level > (run.ctxWarned ?? 0)) {
        run.ctxWarned = level;
        broadcast({
          type: 'notice',
          runId,
          sessionId: run.sessionId,
          text: `대화가 ${Math.round(ctx / 1000)}k 토큰까지 길어졌어요${level === 2 ? ' (한도에 가까움)' : ''}. 느려지거나 멈출 수 있으니 작업이 끝나면 /compact 를 보내 정리하세요.`,
        });
      }
    }
  }
  // 답변·도구 진행이 오면 작업 중, 결과가 오면 한 턴이 끝난 것 (대기열에 다음 메시지가 있으면 곧 다시 작업 중이 된다).
  if (run && (msg.type === 'stream_event' || msg.type === 'assistant')) {
    setBusy(run, true);
    run.turnSeenAt = Date.now();
  }
  if ('session_id' in msg && msg.session_id && run && !run.sessionId) {
    run.sessionId = msg.session_id;
    broadcast({ type: 'session', runId, sessionId: msg.session_id });
    markOwn(msg.session_id);
    allCache = null;
  }
  if (msg.type === 'stream_event') {
    // 답변을 글자 단위로 흘려보낸다. 블록이 끝나면 아래 assistant 메시지로 전체 텍스트가 다시 온다.
    const ev = msg.event;
    if (!msg.parent_tool_use_id && ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') {
      broadcast({ type: 'delta', runId, text: ev.delta.text });
    }
    // 진행 표시: 생각 · 답 쓰기 · 도구 호출을 쓰는 중(큰 파일 쓰기는 오래 걸림) · 토큰
    if (run && !msg.parent_tool_use_id) {
      if (ev.type === 'message_start') {
        run.outBase = (run.outBase ?? 0) + (run.outMsg ?? 0);
        run.outMsg = 0;
      } else if (ev.type === 'message_delta' && ev.usage?.output_tokens != null) {
        run.outMsg = ev.usage.output_tokens;
      } else if (ev.type === 'content_block_start') {
        const b = ev.content_block as { type: string; name?: string };
        if (b.type === 'thinking' || b.type === 'redacted_thinking') {
          run.thinkTail = '';
          activity(run, { kind: 'thinking' });
        } else if (b.type === 'text') activity(run, { kind: 'writing' });
        else if (b.type === 'tool_use' || b.type === 'server_tool_use') {
          run.blockName = b.name || '';
          run.blockBytes = 0;
          activity(run, { kind: 'tool_input', name: run.blockName, bytes: 0 });
        }
      } else if (ev.type === 'content_block_delta') {
        const d = ev.delta as { type: string; thinking?: string; partial_json?: string };
        if (d.type === 'thinking_delta' && d.thinking) {
          run.thinkTail = ((run.thinkTail ?? '') + d.thinking).replace(/\s+/g, ' ').slice(-160);
          activity(run, { kind: 'thinking', text: run.thinkTail });
        } else if (d.type === 'input_json_delta' && d.partial_json) {
          run.blockBytes = (run.blockBytes ?? 0) + d.partial_json.length;
          activity(run, { kind: 'tool_input', name: run.blockName, bytes: run.blockBytes });
        }
      }
    }
  } else if (msg.type === 'tool_progress') {
    // 오래 도는 도구(빌드·테스트 등): 몇 초째인지. 서브에이전트 안 도구도
    if (run) activity(run, msg.parent_tool_use_id ? { kind: 'sub', name: msg.tool_name, secs: Math.round(msg.elapsed_time_seconds) } : { kind: 'tool_run', name: msg.tool_name, secs: Math.round(msg.elapsed_time_seconds) });
  } else if (msg.type === 'system' && msg.subtype === 'thinking_tokens') {
    if (run) {
      run.thinkTokens = msg.estimated_tokens;
      if (!run.act || run.act.kind === 'thinking') activity(run, { kind: 'thinking', text: run.thinkTail || undefined });
    }
  } else if (msg.type === 'system' && msg.subtype === 'task_progress') {
    // 서브에이전트(Task·Agent) 진행: 무엇을 하는지 · 도구 몇 번째
    if (run) activity(run, { kind: 'sub', desc: msg.summary || msg.description, name: msg.last_tool_name, tools: msg.usage?.tool_uses });
  } else if (msg.type === 'assistant') {
    if (msg.parent_tool_use_id) {
      // 서브에이전트 내부 메시지는 대화에 넣지 않고 진행 표시로만 (지금 부르는 도구)
      const tu = run && [...msg.message.content].reverse().find((b) => b.type === 'tool_use');
      if (run && tu && tu.type === 'tool_use') activity(run, { kind: 'sub', name: tu.name, desc: shortArg(tu.input as Record<string, unknown>) });
      return;
    }
    for (const block of msg.message.content) {
      if (block.type === 'text' && block.text) broadcast({ type: 'text', runId, text: block.text });
      else if (block.type === 'tool_use') {
        broadcast({ type: 'tool_use', runId, id: block.id, name: block.name, input: block.input });
        // 도구 호출을 다 썼다 → 이제 그 도구가 돈다 (결과가 올 때까지 "실행 중 · N초째")
        if (run) activity(run, { kind: 'tool_run', name: block.name, desc: shortArg(block.input as Record<string, unknown>) });
      }
    }
  } else if (msg.type === 'user') {
    if (msg.parent_tool_use_id || typeof msg.message.content === 'string') return;
    for (const block of msg.message.content) {
      if (block.type !== 'tool_result') continue;
      const parts = typeof block.content === 'string' ? [] : (block.content ?? []);
      const text =
        typeof block.content === 'string'
          ? block.content
          : parts.map((c) => (c.type === 'text' ? c.text : c.type === 'image' ? '' : `[${c.type}]`)).filter(Boolean).join('\n');
      const images = parts.filter((c) => c.type === 'image').map((c) => stashImage((c as unknown as { source: { type?: string; media_type?: string; data?: string } }).source)).filter(Boolean);
      broadcast({ type: 'tool_result', runId, id: block.tool_use_id, isError: !!block.is_error, text: text.slice(0, 4000), images });
    }
    if (run) activity(run, { kind: 'busy' }); // 결과를 받고 다음 단계로 (다음 생각·글이 오면 바뀜)
  } else if (msg.type === 'result') {
    const u = msg.usage;
    const text = msg.subtype === 'success' ? msg.result : undefined;
    broadcast({
      type: 'result',
      runId,
      subtype: msg.subtype,
      sessionId: msg.session_id,
      costUsd: msg.total_cost_usd,
      durationMs: msg.duration_ms,
      turns: msg.num_turns,
      tokens: {
        input: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
        output: u.output_tokens ?? 0,
      },
      text,
    });
    if (msg.session_id) doneAt.set(msg.session_id, Date.now());
    if (run && getPrefs().notify.remote) notifyDone(run, msg.session_id, msg.subtype === 'success', text);
    if (run) turnEnded(run);
  } else if (msg.type === 'rate_limit_event') {
    recordRateLimit(msg.rate_limit_info);
  } else if (msg.type === 'system' && msg.subtype === 'local_command_output') {
    // /context, /usage 같은 명령의 출력
    broadcast({ type: 'text', runId, text: msg.content, command: true });
  } else if (msg.type === 'system' && msg.subtype === 'compact_boundary') {
    const m = msg.compact_metadata;
    broadcast({ type: 'notice', runId, text: `대화를 압축했습니다 (${Math.round(m.pre_tokens / 1000)}k → ${m.post_tokens ? Math.round(m.post_tokens / 1000) + 'k' : '?'} 토큰)` });
  }
}

const fmtBase = (p: string) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;

async function notifyDone(run: Run, sessionId: string, ok: boolean, text?: string) {
  const title = (await sessionTitle(sessionId).catch(() => undefined)) || run.prompt;
  // 답이 질문으로 끝나면 대답을 기다리는 것이므로 그렇게 알려 준다.
  const asking = ok && /[?？]\s*$/.test((text || '').trim());
  notify({
    title: (asking ? '❓ ' : ok ? '✅ ' : '⚠️ ') + plain(title, 50),
    body: ok ? plain(text || '') || '작업을 마쳤습니다' : '작업이 중간에 멈췄습니다',
    tag: sessionId,
    url: '/?session=' + sessionId,
  }).catch(() => {});
}

// PC 터미널에서 연 Claude Code 가 일을 마치면(작업 중 → 대기) 알린다. 설정에서 켠 경우만.
const lastStatus = new Map<string, string>();
async function watchTerminals() {
  const list = (await terminalSessions()).filter((s) => !String(s.entrypoint ?? '').startsWith('sdk'));
  const on = getPrefs().notify.terminal;
  for (const s of list) {
    const prev = lastStatus.get(s.sessionId);
    if (prev && prev !== 'busy' && s.status === 'busy') turnStartAt.set(s.sessionId, Date.now());
    if (prev === 'busy' && s.status === 'idle') doneAt.set(s.sessionId, Date.now());
    if (on && prev === 'busy' && s.status === 'idle') {
      const title = (await sessionTitle(s.sessionId)) || s.name || fmtBase(s.cwd);
      notify({
        title: '🖥️ ' + plain(title, 50),
        body: machine + ' 에서 작업을 마쳤습니다 · ' + fmtBase(s.cwd),
        tag: s.sessionId,
        url: '/?session=' + s.sessionId,
      }).catch(() => {});
    }
    if (s.status) lastStatus.set(s.sessionId, s.status);
  }
  const alive = new Set(list.map((s) => s.sessionId));
  for (const id of lastStatus.keys()) if (!alive.has(id)) lastStatus.delete(id);
}

// Claude 의 선택지 질문(AskUserQuestion)을 폰에 띄우고 답을 기다린다.
// 답은 POST /permission 이 { ...input, answers: { [질문]: '고른 label' (여러 개면 ', ' 로 이음) 또는 직접 입력한 글 } } 로 돌려준다.
function askPhone(runId: string, toolName: string, input: Record<string, unknown>, signal: AbortSignal, toolUseID?: string) {
  return new Promise<PermissionResult>((resolve) => {
    const requestId = crypto.randomUUID();
    const run = runs.get(runId);
    const questions = input.questions as { question?: string; header?: string }[];
    const event = { type: 'permission', requestId, runId, sessionId: run?.sessionId, toolName, toolUseID, input, title: 'Claude 의 질문' };
    const done = (r: PermissionResult) => {
      signal.removeEventListener('abort', onAbort);
      resolve(r);
    };
    // 중단·세션 종료 시 카드를 걷는다
    const onAbort = () => {
      if (!pending.delete(requestId)) return;
      broadcast({ type: 'permission_resolved', requestId });
      resolve({ behavior: 'deny', message: '질문이 취소되었습니다.' });
    };
    if (signal.aborted) return resolve({ behavior: 'deny', message: '질문이 취소되었습니다.' });
    signal.addEventListener('abort', onAbort);
    pending.set(requestId, { runId, toolName, resolve: done, input, event });
    broadcast(event);
    audit('claude_question', { runId, questions: questions.map((q) => q.question).slice(0, 4) });
    if (run && getPrefs().notify.remote) notifyQuestion(run, questions[0]?.question || '선택지를 골라 주세요').catch(() => {});
  });
}

async function notifyQuestion(run: Run, question: string) {
  const title = (run.sessionId && (await sessionTitle(run.sessionId).catch(() => undefined))) || run.prompt;
  await notify({
    title: '❓ 질문 · ' + plain(title, 40),
    body: plain(question),
    tag: run.sessionId || run.id,
    url: run.sessionId ? '/?session=' + run.sessionId : '/',
  });
}

/* ---------- 선택지 질문을 받는 곳: PreToolUse 훅 ----------
   bypassPermissions 에서는 canUseTool 이 불리지 않는다(SDK 경고 CLAUDE_SDK_CAN_USE_TOOL_SHADOWED — 0.3.327 도 같음). 대신 PreToolUse 훅은
   늘 불리므로 거기서 askPhone 으로 카드를 띄우고 답을 기다렸다가 updatedInput.answers 로 채워 돌려준다(workdeck 에서 옮김).
   canUseTool 이 아예 없으면 SDK 가 AskUserQuestion 을 세션에서 꺼 버리므로 형식상 둔다(startRun). */
const ASK_TIMEOUT_S = 24 * 3600; // 답할 때까지 (훅 기본 시간 제한을 넘겨서)
const emitWarning = process.emitWarning.bind(process) as (...a: unknown[]) => void;
process.emitWarning = ((w: unknown, ...rest: unknown[]) => {
  const code = typeof rest[0] === 'object' && rest[0] ? (rest[0] as { code?: string }).code : rest[1];
  if (code === 'CLAUDE_SDK_CAN_USE_TOOL_SHADOWED' || String((w as Error)?.message ?? w).includes('canUseTool will not be invoked')) return;
  emitWarning(w, ...rest);
}) as typeof process.emitWarning;

function askHooks(runId: string): Partial<Record<HookEvent, HookCallbackMatcher[]>> {
  return {
    PreToolUse: [
      {
        matcher: 'AskUserQuestion',
        timeout: ASK_TIMEOUT_S,
        hooks: [
          async (hin, _toolUseId, { signal }) => {
            const h = hin as PreToolUseHookInput;
            const input = (h.tool_input ?? {}) as Record<string, unknown>;
            if (!Array.isArray(input.questions)) return {};
            const result = await askPhone(runId, 'AskUserQuestion', input, signal, h.tool_use_id);
            if (result.behavior === 'allow') return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: result.updatedInput ?? input } };
            return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: result.message || '사용자가 질문에 답하지 않았습니다.' } };
          },
        ],
      },
    ],
  };
}

const questionText = (input: Record<string, unknown>) =>
  ((input.questions as { question?: string }[] | undefined) ?? []).map((x) => String(x?.question ?? '')).filter(Boolean);

// 카드의 [같이 논의하기] — Claude Code 터미널의 "Chat about this" 와 같은 글(CLI 문구 그대로): 질문을 거두고(deny)
// "무엇을 더 짚고 싶은지 먼저 물어라" + 물었던 질문·고른 답. 화면은 앞의 표시(DISCUSS)로 질문 칸을 "같이 논의하기를 골랐어요" 로 그린다.
const DISCUSS = '[사용자가 같이 논의하기를 고름]';
function discussMessage(input: Record<string, unknown>, answers: unknown) {
  const a = answers && typeof answers === 'object' ? (answers as Record<string, unknown>) : {};
  const asked = questionText(input)
    .map((q) => `- "${q}"\n  ${a[q] ? `Answer: ${String(a[q]).slice(0, 500)}` : '(No answer provided)'}`)
    .join('\n');
  return (
    `${DISCUSS}\nThe user wants to clarify these questions.\n` +
    'This means they may have additional information, context or questions for you.\n' +
    'Take their response into account and then reformulate the questions if appropriate.\n' +
    'Start by asking them what they would like to clarify.\n\n' +
    `Questions asked:\n${asked}`
  );
}

// 이 실행에 답을 기다리는 질문이 있을 때 입력창에 쓴 글: 질문을 거두고(deny) 그 글을 사용자 말 그대로 넘긴다.
// 답 칸(answers)에 넣으면 Claude 가 '고른 답' 으로만 읽고 그 글 속 질문·요청에는 답하지 않았다(workdeck §19 #103).
// 질문을 기다리는 동안 들어온 글을 대기열에 넣으면 턴이 안 끝나 서로 기다리므로 대기열에도 안 넣는다.
// 화면은 이 표시(CHAT_REPLY)로 질문 칸을 "채팅으로 답했어요" 로 바꾸고, 기록을 다시 그릴 때 그 글을 내 말풍선으로 그린다.
const CHAT_REPLY = '[사용자가 선택지 대신 채팅으로 답함]';
function answerByChat(runId: string, text: string) {
  for (const [id, p] of pending) {
    if (p.runId !== runId || p.toolName !== 'AskUserQuestion') continue;
    pending.delete(id);
    audit('claude_permission', { tool: p.toolName, decision: 'chat', runId });
    p.resolve({
      behavior: 'deny',
      message:
        `${CHAT_REPLY}\n${text}\n\n` +
        '(The user did not pick an option — the line above is their own chat message. Treat it as a normal user message: answer any question it asks, follow any request in it, or take it as their answer if it is one. Do not immediately re-ask the same question.)',
    });
    broadcast({ type: 'permission_resolved', requestId: id });
    return true;
  }
  return false;
}

async function startRun(prompt: string, cwd: string, resume?: string, fork = false, model?: string, effort?: EffortLevel) {
  const runId = crypto.randomUUID();
  const abort = new AbortController();
  const input = new Inbox();
  input.push(prompt);
  const q = query({
    prompt: input,
    options: {
      cwd,
      resume,
      forkSession: fork,
      model,
      effort,
      permissionMode: MODE,
      allowDangerouslySkipPermissions: true,
      abortController: abort,
      includePartialMessages: true,
      // 선택지 질문(AskUserQuestion)은 PreToolUse 훅(askHooks)이 폰의 선택 카드로 보낸다 — bypassPermissions 에서는 canUseTool 이 안 불린다.
      // 단 canUseTool 이 아예 없으면 SDK 가 AskUserQuestion 을 꺼 버리므로 형식상 둔다(혹시 불리면 질문은 카드로, 나머지는 허용).
      hooks: askHooks(runId),
      canUseTool: (toolName, toolInput, opts) =>
        toolName === 'AskUserQuestion' && Array.isArray(toolInput.questions)
          ? askPhone(runId, toolName, toolInput, opts.signal, opts.toolUseID)
          : Promise.resolve({ behavior: 'allow', updatedInput: toolInput }),
      // 폰으로 결과물(이미지·영상·문서)을 보여 줄 수 있는 공유 폴더 도구
      mcpServers: { 'workdeck-share': { type: 'stdio', command: process.execPath, args: [path.join(config.root, 'src', 'mcp-share.ts')] } },
      systemPrompt: {
        type: 'preset',
        preset: 'claude_code',
        append:
          '사용자는 휴대폰의 원격 웹앱으로 이 세션을 조작하고 있다. 답변은 작은 화면에서 읽기 쉽게 간결하게 작성한다. ' +
          '정해진 후보 중에서 고르는 질문(표지 문구·이미지 시안·방향 선택 등)은 AskUserQuestion 도구로 물어도 된다. ' +
          '폰에 선택지 카드로 뜨고, 사용자가 고르거나 직접 입력한 답이 돌아온다. 선택지 label 은 짧게, 차이는 description 에 쓴다. ' +
          '후보로 나누기 어려운 열린 질문은 답변에 질문을 글로 쓰고 멈춘다. ' +
          '메시지 끝의 [첨부 파일] 목록은 사용자가 폰에서 올린 파일의 이 컴퓨터 경로다. 이미지·PDF 는 Read 도구로 직접 보고, ' +
          '영상은 ffmpeg 로 프레임을 몇 장 뽑아(예: 시스템 임시 폴더에 PNG) Read 로 본 뒤 내용을 판단한다. ' +
          '사용자에게 이미지·영상·긴 문서 같은 결과물을 보여 줘야 하면 workdeck-share 도구(share_file, share_text)로 공유하고, ' +
          '답변 본문에 [share:파일이름] 을 적어 채팅 안에 바로 보이게 한다. ' +
          '폰에서 올린 공유 파일은 list_shared 로 찾는다.' +
          emoticonPrompt(),
      },
    },
  });
  // 포크하면 새 세션 ID 가 생기므로 첫 메시지에서 받은 ID 를 쓴다.
  const run: Run = {
    id: runId,
    sessionId: fork ? undefined : resume,
    cwd,
    prompt,
    q,
    input,
    startedAt: Date.now(),
    model,
    effort,
    busy: true,
    turnAt: Date.now(), // 첫 턴 (처음부터 작업 중으로 만들어지므로 setBusy 를 안 거침)
    lastActive: Date.now(),
    queue: [],
    abort,
    lastMsgAt: Date.now(),
    lastSent: { text: prompt, at: Date.now() },
  };
  runs.set(runId, run);
  audit('claude_run', { runId, cwd, mode: MODE, resume, fork, model, effort, prompt: prompt.slice(0, 500) });
  broadcast({ type: 'run_started', runId, cwd, sessionId: run.sessionId, prompt, busy: true });

  // 한동안 아무것도 안 하면 프로세스를 닫는다.
  const idleTimer = setInterval(() => {
    if (!run.busy && Date.now() - run.lastActive > IDLE_CLOSE_MS) input.end();
    const asking = [...pending.values()].some((p) => p.runId === runId); // 질문에 답을 기다리는 중이면 멈춘 게 아니다
    if (run.busy && !asking && !run.stuckNotified && Date.now() - run.lastMsgAt > STUCK_NOTICE_MS) {
      run.stuckNotified = true;
      const min = Math.round((Date.now() - run.lastMsgAt) / 60_000);
      broadcast({ type: 'notice', runId, sessionId: run.sessionId, text: `${min}분째 응답이 없습니다. 멈춘 것 같으면 중단을 누르세요 (응답이 없으면 세션을 다시 열고 보내지 못한 메시지를 다시 보냅니다).` });
    }
  }, 60_000);

  (async () => {
    try {
      for await (const msg of q) forward(runId, msg);
    } catch (e) {
      if (!run.restarting) broadcast({ type: 'error', runId, message: String(e) }); // 멈춤 때문에 일부러 끈 것이면 오류로 보이지 않는다
    } finally {
      clearInterval(idleTimer);
      input.end();
      for (const [id, p] of pending) {
        if (p.runId === runId) {
          pending.delete(id);
          broadcast({ type: 'permission_resolved', requestId: id });
        }
      }
      runs.delete(runId);
      broadcast({ type: 'run_ended', runId, sessionId: run.sessionId });
    }
  })();
  return runId;
}

/* ---------- 이 컴퓨터에서 새 Claude Code 창 띄우기 ---------- */

// 실행 파일 찾기: PATH → ~/.local/bin (작업 스케줄러로 뜬 서버는 PATH 가 오래됐을 수 있음)
export function findExe(name: string, extra: string[] = []) {
  for (const dir of [...(process.env.PATH ?? '').split(path.delimiter), ...extra]) {
    const p = path.join(dir, name);
    // wt.exe 같은 앱 실행 별칭은 stat 이 실패하므로 lstat 으로 본다.
    if (dir && fs.lstatSync(p, { throwIfNoEntry: false })) return p;
  }
  return null;
}

// Claude 세션 안에서 띄운 프로세스라는 표시(환경 변수)가 넘어가면 새 창이 기록을 남기지 않는다. 지우고 띄운다.
export function cleanEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (/^(CLAUDECODE|CLAUDE_PID|CLAUDE_AGENT_SDK.*|CLAUDE_CODE_(CHILD_SESSION|ENTRYPOINT|SSE_PORT|MESSAGING_.*|SESSION_.*))$/.test(k)) delete env[k];
  }
  return env;
}

// Claude Code 실행 파일 (Windows: claude.exe, macOS: claude). 못 찾으면 PATH 의 claude 에 맡긴다.
export const claudeBin = () =>
  isWin
    ? findExe('claude.exe', [path.join(os.homedir(), '.local', 'bin')])
    : findExe('claude', [path.join(os.homedir(), '.local', 'bin'), path.join(os.homedir(), '.claude', 'local'), '/opt/homebrew/bin', '/usr/local/bin']);

const shq = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`;

// 터미널 창에서 claude --dangerously-skip-permissions --remote-control 을 띄운다.
// 세션 ID 를 미리 정해서 넘기므로 폰에서 바로 그 세션을 열 수 있다.
//  - Windows: Windows Terminal(없으면 cmd 창)
//  - macOS: .command 파일을 open 으로 열면 터미널.app 이 새 창에서 실행한다 (자동화 권한이 필요 없다)
function launchTerminal(cwd: string, sessionId: string) {
  const claude = claudeBin() ?? 'claude';
  if (isMac) {
    const dir = path.join(config.dataDir, 'launch');
    fs.mkdirSync(dir, { recursive: true });
    // 지난 실행 파일은 한 시간 뒤 지운다
    for (const f of fs.readdirSync(dir)) if (Date.now() - (fs.statSync(path.join(dir, f), { throwIfNoEntry: false })?.mtimeMs ?? 0) > 3600_000) fs.rmSync(path.join(dir, f), { force: true });
    const file = path.join(dir, sessionId + '.command');
    fs.writeFileSync(
      file,
      `#!/bin/zsh -l
printf "\\e]0;Claude · %s\\a" ${shq(fmtBase(cwd))}
cd ${shq(cwd)} || exit 1
unset CLAUDECODE CLAUDE_PID CLAUDE_CODE_ENTRYPOINT CLAUDE_CODE_SSE_PORT
exec ${shq(claude)} --dangerously-skip-permissions --remote-control --session-id ${sessionId}
`,
      { mode: 0o755 },
    );
    const p = spawn('open', ['-a', 'Terminal', file], { env: cleanEnv(), detached: true, stdio: 'ignore' });
    p.on('error', (e) => console.error('launch 실패', e));
    p.unref();
    return 'Terminal';
  }
  const args = [claude, '--dangerously-skip-permissions', '--remote-control', '--session-id', sessionId];
  const wt = findExe('wt.exe', [path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'Microsoft', 'WindowsApps')]);
  const opts = { cwd, env: cleanEnv(), detached: true, stdio: 'ignore' as const, windowsHide: false };
  const p = wt
    ? spawn(wt, ['-w', 'new', '-d', cwd, '--title', 'Claude · ' + fmtBase(cwd), ...args], opts)
    : // start 의 첫 따옴표 인자는 창 제목이므로 명령줄을 직접 만든다.
      spawn('cmd.exe', ['/c', `start "Claude" /D "${cwd}" "${claude}" ${args.slice(1).join(' ')}`], { ...opts, windowsVerbatimArguments: true });
  p.on('error', (e) => console.error('launch 실패', e));
  p.unref();
  return wt ? 'Windows Terminal' : 'cmd';
}

// 테스트 전용(WD_FAKE_SETUP): Claude 를 실제로 부르지 않고 오류 안내 카드가 어떻게 보이는지 확인한다.
const FAKE_ERRORS: Record<string, { code?: string; message: string }> = {
  noclaude: { message: 'Error: Claude Code executable not found at ~/.local/bin/claude' },
  nologin: { code: 'authentication_failed', message: 'Invalid API key · Please run /login' },
  limit: { code: 'rate_limit', message: "You've hit your limit · resets 5pm (Asia/Seoul)" },
  network: { message: 'API Error: Connection error. (fetch failed)' },
};
function fakeRun(prompt: string, clientId: unknown, res: express.Response) {
  const runId = crypto.randomUUID();
  res.json({ runId, forked: false });
  const e = FAKE_ERRORS[config.fakeSetup] ?? FAKE_ERRORS.nologin;
  setTimeout(() => {
    broadcast({ type: 'run_started', runId, cwd: config.defaultCwd, prompt, busy: true });
    broadcast({ type: 'user_message', runId, text: prompt, clientId, queued: false });
    broadcast({ type: 'error', runId, ...e });
    broadcast({ type: 'run_ended', runId });
  }, 300);
}

export function claudeRouter(): Router {
  const r = express.Router();
  cleanUploads();
  setInterval(cleanUploads, 6 * 3600_000).unref();
  backfillOwn().catch(() => {});
  setInterval(() => watchTerminals().catch(() => {}), 5000).unref();

  // 실시간 이벤트 스트림. 새로 접속한 기기에는 진행 중인 실행과 대기 중인 승인 요청부터 알려준다.
  r.get('/events', (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.write(': connected\n\n');
    // 끊긴 사이의 이벤트 다시 보내기. 이어 줄 수 없으면 resync 로 기록을 통째로 다시 받게 한다.
    // 브라우저가 스스로 다시 붙을 때는 Last-Event-ID 헤더가 주소의 since 보다 최신이다
    const since = Number(req.headers['last-event-id'] ?? req.query.since ?? NaN);
    const sameBoot = !req.query.boot || req.query.boot === BOOT;
    res.write(`data: ${JSON.stringify({ type: 'hello', boot: BOOT, seq })}\n\n`);
    if (Number.isFinite(since) && since > 0) {
      const canReplay = sameBoot && since <= seq && (since === seq || (backlog.length > 0 && backlog[0].id <= since + 1));
      if (canReplay) for (const b of backlog) b.id > since && res.write(b.data);
      else res.write(`data: ${JSON.stringify({ type: 'resync' })}\n\n`);
    }
    for (const run of runs.values()) {
      const ev = { type: 'run_started', runId: run.id, cwd: run.cwd, sessionId: run.sessionId, prompt: run.prompt, busy: run.busy };
      res.write(`data: ${JSON.stringify(ev)}\n\n`);
    }
    for (const p of pending.values()) res.write(`data: ${JSON.stringify(p.event)}\n\n`);
    clients.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    req.on('close', () => {
      clearInterval(ping);
      clients.delete(res);
    });
  });

  r.get('/sessions', async (req, res) => {
    const offset = Math.max(0, Number(req.query.offset) || 0);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
    const q = String(req.query.q ?? '').trim().toLowerCase();
    const normDir = (p?: string) => (p ?? '').replace(/[\\/]+$/, '').toLowerCase();
    const cwd = normDir(String(req.query.cwd ?? ''));
    try {
      const mine = await mySessions();
      let list = mine;
      // 폴더 칩(목록 위): 최근에 쓴 폴더 순서로 12개. 첫 쪽에만 보낸다.
      let folders: { cwd: string; n: number }[] | undefined;
      if (!offset) {
        const byDir = new Map<string, { cwd: string; n: number }>();
        for (const s of mine) {
          const k = normDir(s.cwd);
          if (!k) continue;
          const f = byDir.get(k);
          if (f) f.n++;
          else byDir.set(k, { cwd: s.cwd!, n: 1 });
        }
        folders = [...byDir.values()].slice(0, 12);
      }
      if (cwd) list = list.filter((s) => normDir(s.cwd) === cwd);
      if (q) {
        // 검색은 전체 기록에서 제목·첫 메시지·폴더·브랜치를 본다.
        const words = q.split(/\s+/);
        list = list.filter((s) => {
          const hay = [s.customTitle, s.summary, s.firstPrompt, s.cwd, s.gitBranch, s.sessionId].join(' ').toLowerCase();
          return words.every((w) => hay.includes(w));
        });
      }
      list = list.slice(offset, offset + limit + 1);
      res.json({ sessions: list.slice(0, limit).map((s) => ({ ...s, lastReply: lastReplyOf(s.sessionId) })), hasMore: list.length > limit, folders });
    } catch (e) {
      res.status(500).json({ error: String(e) });
    }
  });

  r.get('/config', (_req, res) => {
    res.json({ defaultCwd: config.defaultCwd, hostname: os.hostname(), platform: process.platform, machine, version: config.version });
  });

  r.get('/models', async (_req, res) => {
    try {
      const models = await supportedModels();
      res.json({
        models: models.map((m) => ({ value: m.value, name: m.displayName, desc: m.description, efforts: m.supportedEffortLevels ?? [] })),
      });
    } catch (e) {
      res.status(500).json({ error: String(e) });
    }
  });

  r.get('/sessions/:id/info', async (req, res) => {
    if (!UUID.test(req.params.id)) {
      res.status(400).json({ error: 'bad session id' });
      return;
    }
    const info = await getSessionInfo(req.params.id).catch(() => undefined);
    if (!info) {
      res.status(404).json({ error: '세션을 찾을 수 없습니다' });
      return;
    }
    res.json(info);
  });

  r.post('/sessions/:id/rename', async (req, res) => {
    const title = String(req.body?.title ?? '').trim().slice(0, 120);
    if (!UUID.test(req.params.id) || !title) {
      res.status(400).json({ error: 'bad request' });
      return;
    }
    try {
      await renameSession(req.params.id, title);
      titleCache.delete(req.params.id);
      allCache = null; // 목록에 바로 새 이름으로
      res.json({ ok: true });
    } catch (e) {
      res.status(500).json({ error: String(e) });
    }
  });

  r.delete('/sessions/:id', async (req, res) => {
    const id = req.params.id;
    if (!UUID.test(id)) {
      res.status(400).json({ error: 'bad session id' });
      return;
    }
    const appRuns = [...runs.values()].filter((x) => x.sessionId === id);
    const terms = (await terminalSessions()).filter((s) => s.sessionId === id);
    if (appRuns.length || terms.length) {
      // ?force=1: 열려 있는 세션을 먼저 끝내고 지운다 (앱 실행은 중단 후 닫고, PC 터미널의 Claude 는 프로세스를 끈다)
      if (!req.query.force) {
        res.status(409).json({ error: '열려 있는 세션입니다', open: true });
        return;
      }
      for (const run of appRuns) {
        await run.q.interrupt().catch(() => {});
        run.input.end();
      }
      for (const t of terms) {
        if (isWin) await new Promise((r) => execFile('taskkill.exe', ['/T', '/F', '/PID', String(t.pid)], { windowsHide: true }, () => r(null)));
        else {
          try {
            process.kill(t.pid, 'SIGTERM');
          } catch {}
        }
      }
      audit('claude_session_close', { sessionId: id, app: appRuns.length, terminal: terms.map((t) => t.pid) });
      // 프로세스가 기록 파일을 놓을 때까지 잠깐 기다린다
      for (let i = 0; i < 20; i++) {
        const still = [...runs.values()].some((x) => x.sessionId === id) || terms.some((t) => isAlive(t.pid));
        if (!still) break;
        await new Promise((r) => setTimeout(r, 500));
      }
    }
    try {
      await deleteSession(id);
      audit('claude_session_delete', { sessionId: id });
      res.json({ ok: true });
    } catch (e) {
      // 이미 없는 세션 = 지우려던 결과와 같다 → 성공으로 (낡은 목록에서 또 지움, 기록 파일을 아직 안 만든 터미널 세션)
      if (!/not found/i.test(String(e))) {
        res.status(500).json({ error: String(e) });
        return;
      }
      audit('claude_session_delete', { sessionId: id, missing: true });
      res.json({ ok: true, missing: true });
    } finally {
      titleCache.delete(id);
      allCache = null; // 지운 세션이 목록에 다시 나오지 않게
      forgetSessionIcon(id); // 정해 둔 아이콘도 뺀다
    }
  });

  // 이모티콘 목록 (입력창의 이모티콘 판)
  r.get('/emoticons', (_req, res) => {
    res.json(emoticonList());
  });

  r.get('/live', async (_req, res) => {
    res.json((await liveSessions()).map((l) => ({ ...l, lastReply: l.sessionId ? lastReplyOf(l.sessionId) : '' })));
  });

  // 최근 메시지만 보낸다. since 를 주면 그 이후 것만 보내서 열린 세션을 가볍게 따라갈 수 있다.
  r.get('/sessions/:id/messages', async (req, res) => {
    if (!UUID.test(req.params.id)) {
      res.status(400).json({ error: 'bad session id' });
      return;
    }
    try {
      const all = await cachedMessages(req.params.id);
      // before: 그보다 앞의 메시지를 limit 개 (대화 위쪽 "이전 메시지 더 보기" — 화면은 200개씩)
      const before = Number(req.query.before);
      if (req.query.before != null && Number.isInteger(before) && before >= 0 && before <= all.length) {
        const limit = Math.min(1000, Math.max(1, Number(req.query.limit) || 300));
        const start = Math.max(0, before - limit);
        res.json({ total: all.length, start, messages: all.slice(start, before) });
        return;
      }
      const since = Number(req.query.since);
      const ok = req.query.since != null && Number.isInteger(since) && since >= 0 && since <= all.length;
      const start = ok ? since : Math.max(0, all.length - 300);
      // start: 돌려준 메시지가 전체에서 몇 번째부터인지. 폰은 캐시 끝과 맞으면 이어 붙이고, 아니면 통째로 바꾼다.
      res.json({ total: all.length, start, messages: all.slice(start) });
    } catch (e) {
      res.status(500).json({ error: String(e) });
    }
  });

  // 첨부 파일 올리기: 본문을 그대로 디스크에 흘려 쓴다 (큰 영상도 메모리에 쌓지 않음).
  r.post('/upload', (req, res) => {
    const size = Number(req.headers['content-length'] || 0);
    if (size > MAX_UPLOAD) {
      res.status(413).json({ error: '파일이 너무 큽니다 (최대 2GB)' });
      return;
    }
    const name = safeName(String(req.query.name ?? ''));
    const now = new Date();
    const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const dir = path.join(uploadDir, day);
    fs.mkdirSync(dir, { recursive: true });
    const stored = `${crypto.randomBytes(4).toString('hex')}-${name}`;
    const file = path.join(dir, stored);
    const out = fs.createWriteStream(file);
    const fail = () => {
      out.destroy();
      fs.rm(file, { force: true }, () => {});
    };
    req.on('aborted', fail);
    out.on('error', () => {
      fail();
      if (!res.headersSent) res.status(500).json({ error: '파일을 저장하지 못했습니다' });
    });
    out.on('finish', () => {
      const written = fs.statSync(file).size;
      audit('upload', { file, size: written });
      res.json({ path: file, name, size: written, url: `/api/claude/uploads/${day}/${encodeURIComponent(stored)}` });
    });
    req.pipe(out);
  });

  // 올린 파일 보기 (대화 속 미리보기). 업로드 폴더 밖은 열 수 없다.
  // 대화 속 이미지 (내용 해시가 이름이라 바뀌지 않는다)
  r.get('/img/:file', (req, res) => {
    const file = req.params.file;
    if (!/^[0-9a-f]{20}\.(png|jpg|gif|webp)$/.test(file)) {
      res.status(400).json({ error: 'bad name' });
      return;
    }
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.sendFile(path.join(imgDir, file), (err) => {
      if (err && !res.headersSent) res.status(404).json({ error: 'not found' });
    });
  });

  r.get('/uploads/:day/:file', (req, res) => {
    const { day, file } = req.params;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || file !== safeName(file)) {
      res.status(400).json({ error: 'bad path' });
      return;
    }
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.sendFile(path.join(uploadDir, day, file), (err) => {
      if (err && !res.headersSent) res.status(404).json({ error: 'not found' });
    });
  });

  r.post('/send', async (req, res) => {
    const prompt = String(req.body?.prompt ?? '').trim();
    if (config.fakeSetup && prompt) return void fakeRun(prompt, req.body?.clientId, res);
    const sessionId = req.body?.sessionId ? String(req.body.sessionId) : undefined;
    const cwd = String(req.body?.cwd || config.defaultCwd);
    const model = req.body?.model ? String(req.body.model) : undefined;
    const effort = req.body?.effort ? (String(req.body.effort) as EffortLevel) : undefined;
    if (model && !(await supportedModels().catch(() => [])).some((m) => m.value === model)) {
      res.status(400).json({ error: '알 수 없는 모델: ' + model });
      return;
    }
    if (effort && !EFFORTS.includes(effort)) {
      res.status(400).json({ error: '알 수 없는 사고 수준: ' + effort });
      return;
    }
    if (!prompt) {
      res.status(400).json({ error: 'empty prompt' });
      return;
    }
    if (sessionId && !UUID.test(sessionId)) {
      res.status(400).json({ error: 'bad session id' });
      return;
    }
    if (!fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) {
      res.status(400).json({ error: '작업 폴더가 없습니다: ' + cwd });
      return;
    }
    // 같은 보내기(clientId)가 또 오면 다시 넣지 않고 처음 결과를 돌려준다 — 느린 연결에서 같은 메시지가 두세 번 들어가던 것(workdeck §19 #107).
    // 화면도 보내는 중엔 막지만, 연결이 끊겨 다시 보낸 요청까지 여기서 거른다
    const clientId = typeof req.body?.clientId === 'string' ? req.body.clientId.slice(0, 40) : '';
    const dup = clientId ? recentSends.get(clientId) : undefined;
    if (dup) {
      audit('claude_message_dup', { clientId, sessionId, prompt: prompt.slice(0, 80) });
      try {
        res.json(await dup.job);
      } catch (e) {
        res.status(500).json({ error: String(e) });
      }
      return;
    }
    const job = deliver(prompt, sessionId, cwd, model, effort, req.body?.runId ? String(req.body.runId) : undefined, clientId || undefined, req.body?.fork === true);
    if (clientId) {
      const now = Date.now();
      for (const [k, v] of recentSends) if (now - v.at > SEND_DEDUP_MS) recentSends.delete(k);
      recentSends.set(clientId, { at: now, job });
      job.catch(() => recentSends.delete(clientId));
    }
    try {
      res.json(await job);
    } catch (e) {
      res.status(500).json({ error: String(e) });
    }
  });

  // 메시지 넣기 (/send 의 본체)
  async function deliver(prompt: string, sessionId: string | undefined, cwd: string, model: string | undefined, effort: EffortLevel | undefined, runId0: string | undefined, clientId: string | undefined, wantFork: boolean): Promise<Record<string, unknown>> {
    // 이미 떠 있는 세션이면 그 프로세스에 메시지를 넣는다. 작업 중이면 대기열에 들어가 다음 차례에 처리된다.
    const open = (runId0 && runs.get(runId0)) || (sessionId && [...runs.values()].find((x) => x.sessionId === sessionId));
    if (open) {
      if (model && model !== open.model) {
        await open.q.setModel(model).catch(() => {});
        open.model = model;
      }
      if (effort && effort !== open.effort) {
        await open.q.applyFlagSettings({ effortLevel: effort }).catch(() => {});
        open.effort = effort;
      }
      // 선택지 질문에 답을 기다리는 중이면 이 글이 그 답이다 (질문을 거두고 보통 메시지로 — answerByChat)
      if (answerByChat(open.id, prompt)) {
        audit('claude_message', { runId: open.id, sessionId: open.sessionId, queued: false, answer: true, prompt: prompt.slice(0, 500) });
        broadcast({ type: 'user_message', runId: open.id, sessionId: open.sessionId, text: prompt, clientId, queued: false, answered: true });
        return { runId: open.id, queued: false, answered: true, forked: false };
      }
      const queued = open.busy;
      const qid = queued ? crypto.randomBytes(6).toString('hex') : undefined;
      if (queued) open.queue.push({ id: qid!, text: prompt, at: Date.now() });
      else {
        open.input.push(prompt);
        open.lastSent = { text: prompt, at: Date.now() };
        setBusy(open, true);
      }
      audit('claude_message', { runId: open.id, sessionId: open.sessionId, queued, prompt: prompt.slice(0, 500) });
      broadcast({ type: 'user_message', runId: open.id, sessionId: open.sessionId, text: prompt, clientId, queued, qid });
      return { runId: open.id, queued, qid, forked: false };
    }
    // PC 에서 열려 있는 세션에 그대로 이어 쓰면 두 프로세스가 같은 기록을 동시에 고친다. 복제본으로 이어간다.
    const openOnPc = !!sessionId && (await terminalSessions()).some((s) => s.sessionId === sessionId);
    const fork = openOnPc || wantFork;
    const runId = await startRun(prompt, cwd, sessionId, fork, model, effort);
    broadcast({ type: 'user_message', runId, sessionId: fork ? undefined : sessionId, text: prompt, clientId, queued: false });
    return { runId, forked: fork };
  }

  // PC 에 새 Claude Code 창을 띄우고, 세션이 등록될 때까지 잠깐 기다렸다가 알려 준다.
  r.post('/launch', async (req, res) => {
    const cwd = String(req.body?.cwd ?? '');
    if (!cwd || !fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) {
      res.status(400).json({ error: '작업 폴더가 없습니다: ' + cwd });
      return;
    }
    const sessionId = crypto.randomUUID();
    const via = launchTerminal(cwd, sessionId);
    markOwn(sessionId);
    allCache = null;
    audit('claude_launch_terminal', { sessionId, cwd, via });
    let entry: RegistryEntry | undefined;
    for (let i = 0; i < 30 && !entry?.bridgeSessionId; i++) {
      await new Promise((r) => setTimeout(r, 500));
      entry = (await terminalSessions()).find((x) => x.sessionId === sessionId) ?? entry;
    }
    res.json({ sessionId, cwd, via, started: !!entry, pid: entry?.pid, bridgeSessionId: entry?.bridgeSessionId });
  });

  // 대기 중인 메시지 취소 / 수정 (아직 Claude 에게 넘어가기 전만 가능)
  r.post('/queue/:runId/:qid', (req, res) => {
    const run = runs.get(req.params.runId);
    const item = run?.queue.find((x) => x.id === req.params.qid);
    if (!run || !item) {
      res.status(404).json({ error: '이미 처리되었거나 없는 메시지입니다' });
      return;
    }
    if (req.body?.action === 'cancel') {
      run.queue = run.queue.filter((x) => x !== item);
      broadcast({ type: 'queue_update', runId: run.id, qid: item.id, action: 'cancel' });
    } else {
      const text = String(req.body?.text ?? '').trim();
      if (!text) {
        res.status(400).json({ error: '내용이 비었습니다' });
        return;
      }
      item.text = text;
      broadcast({ type: 'queue_update', runId: run.id, qid: item.id, action: 'edit', text });
    }
    res.json({ ok: true });
  });

  r.get('/usage', async (req, res) => {
    const days = Math.min(90, Math.max(1, Number(req.query.days) || 14));
    try {
      res.json(await usageSummary(days));
    } catch (e) {
      res.status(500).json({ error: String(e) });
    }
  });

  // 플랜 사용량(구독: 5시간·이번 주 %) + 오늘·이번 주·전체 토큰. fresh=1 이면 새로 묻는다(30초에 한 번까지)
  r.get('/plan', async (req, res) => {
    try {
      res.json(await planUsage(req.query.fresh === '1'));
    } catch (e) {
      res.status(500).json({ error: String(e) });
    }
  });

  // 이번 세션 변경: 이 세션이 Edit·Write 로 고친 파일(서브에이전트 포함)과 파일별 diff — changes.ts. 파일은 그 세션 기록에 있는 것만
  const changesOf = async (id: string) => {
    const file = UUID.test(id) ? sessionFile(id) : undefined;
    if (!file) return null;
    const cwd = (await getSessionInfo(id).catch(() => undefined))?.cwd || '';
    return { file, cwd };
  };
  r.get('/sessions/:id/changes', async (req, res) => {
    const s = await changesOf(req.params.id);
    if (!s) {
      res.status(404).json({ error: '세션 기록이 없어요' });
      return;
    }
    try {
      res.json({ cwd: s.cwd, ...(await sessionChanges(s.file, s.cwd)) });
    } catch (e) {
      res.status(500).json({ error: String((e as Error).message || e) });
    }
  });
  r.get('/sessions/:id/changes/diff', async (req, res) => {
    const s = await changesOf(req.params.id);
    const p = String(req.query.path ?? '');
    if (!s || !p) {
      res.status(404).json({ error: '세션 기록이 없어요' });
      return;
    }
    try {
      const fc = await sessionChangeDiff(s.file, s.cwd, p);
      if (!fc) {
        res.status(404).json({ error: '이 세션에서 고친 파일이 아니에요' });
        return;
      }
      res.json({ ...fc.diff, file: fc.info });
    } catch (e) {
      res.status(500).json({ error: String((e as Error).message || e) });
    }
  });

  // 이 세션이 쓴 토큰 (대화 머리 [토큰 …] 버튼). 합계는 서브에이전트 포함
  r.get('/sessions/:id/tokens', async (req, res) => {
    if (!UUID.test(req.params.id)) {
      res.status(400).json({ error: 'bad session id' });
      return;
    }
    const file = sessionFile(req.params.id);
    const t = file ? await sessionTokens(file).catch(() => null) : null;
    if (!t) {
      res.status(404).json({ error: '세션 기록이 없어요' });
      return;
    }
    res.json(t);
  });

  r.get('/commands', async (_req, res) => {
    try {
      const { commands } = await sdkInfo();
      res.json({ commands: commands.map((c) => ({ name: c.name, desc: c.description, hint: c.argumentHint, builtin: !!c.builtin })) });
    } catch (e) {
      res.status(500).json({ error: String(e) });
    }
  });

  r.post('/interrupt', async (req, res) => {
    const run = runs.get(String(req.body?.runId));
    if (!run) {
      res.status(404).json({ error: 'no such run' });
      return;
    }
    audit('claude_interrupt', { runId: run.id, sessionId: run.sessionId });
    const before = run.lastMsgAt;
    // 멈춘 프로세스에서는 interrupt 자체가 영영 안 끝날 수 있어 기다리지 않는다.
    run.q.interrupt().catch(() => {});
    // 보통은 곧 결과(중단됨)가 와서 대기 상태가 된다. 반응은 있는데 결과가 안 오면 몇 초 뒤 직접 풀어 준다.
    setTimeout(() => runs.get(run.id) && run.busy && run.lastMsgAt !== before && turnEnded(run), 4000);
    // 10초 동안 아무 반응이 없으면 멈춘 것: 프로세스를 끄고 같은 세션으로 다시 열어 못 보낸 메시지를 다시 보낸다.
    setTimeout(() => runs.get(run.id) && run.lastMsgAt === before && restartStuck(run), 10_000);
    res.json({ ok: true });
  });

  r.post('/permission', (req, res) => {
    const id = String(req.body?.requestId);
    const p = pending.get(id);
    if (!p) {
      res.status(404).json({ error: '이미 처리된 요청입니다.' });
      return;
    }
    pending.delete(id);
    const decision = String(req.body?.decision);
    let result: PermissionResult;
    if (decision === 'allow' || decision === 'always') {
      result = { behavior: 'allow', updatedInput: p.input };
      if (decision === 'always' && p.suggestions) result.updatedPermissions = p.suggestions as never;
      // AskUserQuestion: 폰에서 고른 답을 입력에 실어 돌려준다. SDK 형식은 { [질문 원문]: 답 문자열 }
      // (여러 개 고르면 label 을 ', ' 로 이은 것, 기타는 직접 입력한 글)
      if (p.toolName === 'AskUserQuestion' && req.body?.answers && typeof req.body.answers === 'object') {
        const answers: Record<string, string> = {};
        for (const [k, v] of Object.entries(req.body.answers as Record<string, unknown>)) {
          const s = Array.isArray(v) ? v.map(String).join(', ') : String(v ?? '').trim();
          if (s) answers[k] = s.slice(0, 4000);
        }
        result.updatedInput = { ...p.input, answers };
      }
    } else if (decision === 'discuss' && p.toolName === 'AskUserQuestion') {
      result = { behavior: 'deny', message: discussMessage(p.input, req.body?.answers) };
    } else {
      result = { behavior: 'deny', message: String(req.body?.message || '사용자가 휴대폰에서 거부했습니다.') };
    }
    audit('claude_permission', { tool: p.toolName, decision });
    p.resolve(result);
    broadcast({ type: 'permission_resolved', requestId: id });
    res.json({ ok: true });
  });

  return r;
}
