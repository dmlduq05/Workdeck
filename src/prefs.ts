import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import type { Router } from 'express';
import { config } from './config.ts';

// 여러 기기(폰, PC 브라우저)가 함께 쓰는 설정. 작은 JSON 하나로 충분하다.
export type Snippet = { id: string; title: string; text: string };
export type Prefs = {
  pins: string[]; // 고정한 Claude 세션 ID
  snippets: Snippet[]; // 자주 쓰는 프롬프트
  notify: { remote: boolean; terminal: boolean }; // 폰에서 띄운 실행 / PC 터미널 세션 알림
  sessionIcons: Record<string, string>; // Claude 세션 줄 아이콘: 세션 ID → 'p:<아이콘>'(public/sprites) | 'c:<id>'(올린 그림, data/session-icons)
};

const file = path.join(config.dataDir, 'prefs.json');
const DEFAULTS: Prefs = { pins: [], snippets: [], notify: { remote: true, terminal: false }, sessionIcons: {} };
export const SESSION_ICON = /^(p:[a-z]{2,12}|c:[0-9a-f]{16})$/;

function load(): Prefs {
  try {
    const p = JSON.parse(fs.readFileSync(file, 'utf8'));
    const icons = p.sessionIcons && typeof p.sessionIcons === 'object' && !Array.isArray(p.sessionIcons) ? p.sessionIcons : {};
    return { ...DEFAULTS, ...p, notify: { ...DEFAULTS.notify, ...p.notify }, sessionIcons: icons };
  } catch {
    return structuredClone(DEFAULTS);
  }
}

let prefs = load();

export const getPrefs = () => prefs;

const str = (v: unknown, max: number) => String(v ?? '').slice(0, max);

// 받은 값은 형식을 다시 맞춰서 저장한다 (모르는 키나 큰 값은 버림).
function clean(input: Partial<Prefs>): Partial<Prefs> {
  const out: Partial<Prefs> = {};
  if (Array.isArray(input.pins)) out.pins = [...new Set(input.pins.map((x) => str(x, 64)))].slice(0, 100);
  if (Array.isArray(input.snippets)) {
    out.snippets = input.snippets
      .map((s) => ({ id: str(s?.id, 40), title: str(s?.title, 80), text: str(s?.text, 8000) }))
      .filter((s) => s.id && s.text.trim())
      .slice(0, 100);
  }
  if (input.notify && typeof input.notify === 'object') {
    out.notify = { remote: !!input.notify.remote, terminal: !!input.notify.terminal };
  }
  // 세션 아이콘은 받은 것만 고쳐 넣는다(여러 기기가 서로 다른 세션을 바꿔도 덮어쓰지 않게). '' 또는 null = 기본 아이콘으로
  if (input.sessionIcons && typeof input.sessionIcons === 'object' && !Array.isArray(input.sessionIcons)) {
    const m = { ...prefs.sessionIcons };
    for (const [k, v] of Object.entries(input.sessionIcons as Record<string, unknown>).slice(0, 200)) {
      if (!/^[0-9a-f-]{36}$/i.test(k)) continue;
      if (v === '' || v === null) delete m[k];
      else if (typeof v === 'string' && SESSION_ICON.test(v)) {
        delete m[k]; // 새로 정한 것을 뒤로 (아래에서 오래된 것부터 자른다)
        m[k] = v;
      }
    }
    const keys = Object.keys(m);
    for (const k of keys.slice(0, Math.max(0, keys.length - 500))) delete m[k];
    out.sessionIcons = m;
  }
  return out;
}

// 서버 안에서 설정 고치기 (세션을 지우면 아이콘도 빼기 등)
export function patchPrefs(patch: Partial<Prefs>) {
  prefs = { ...prefs, ...clean(patch) };
  fs.writeFileSync(file, JSON.stringify(prefs, null, 2));
  return prefs;
}

export function prefsRouter(): Router {
  const r = express.Router();
  r.get('/', (_req, res) => {
    res.json(prefs);
  });
  // 바꾼 항목만 보낸다. 항목 단위로 통째로 덮어쓴다.
  r.patch('/', (req, res) => {
    res.json(patchPrefs(req.body ?? {}));
  });
  return r;
}
