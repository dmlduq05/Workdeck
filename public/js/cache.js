// 대화 기록 캐시 (IndexedDB). 세션을 다시 열면 저장해 둔 기록을 바로 그리고, 서버에서는 새 메시지만 받는다.
// iOS 가 앱을 내렸다 다시 띄워도 남는다. 세션당 최근 300개, 최근에 본 40개 세션만 둔다.
const DB = 'wd-cache';
const STORE = 'history';
const KEEP_SESSIONS = 40;
const KEEP_MESSAGES = 300;

let dbp = null;
function db() {
  dbp ??= new Promise((resolve, reject) => {
    // 2: 기록 속 이미지가 base64 대신 주소로 바뀜 → 옛 캐시는 비우고 새로 받는다
    const req = indexedDB.open(DB, 2);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (d.objectStoreNames.contains(STORE)) d.deleteObjectStore(STORE);
      d.createObjectStore(STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }).catch(() => null); // 사생활 보호 모드 등에서 실패하면 캐시 없이 동작
  return dbp;
}

function tx(mode, fn) {
  return db().then(
    (d) =>
      d &&
      new Promise((resolve) => {
        const t = d.transaction(STORE, mode);
        const r = fn(t.objectStore(STORE));
        t.oncomplete = () => resolve(r?.result);
        t.onerror = t.onabort = () => resolve(undefined);
      }),
  );
}

// 큰 도구 결과는 줄여서 저장한다 (화면에도 4000자까지만 보임).
function slim(m) {
  const c = m?.message?.content;
  if (!Array.isArray(c)) return m;
  let changed = false;
  const content = c.map((b) => {
    if (b.type === 'tool_result' && typeof b.content === 'string' && b.content.length > 4000) {
      changed = true;
      return { ...b, content: b.content.slice(0, 4000) };
    }
    if (b.type === 'tool_result' && Array.isArray(b.content)) {
      changed = true;
      // 그림은 짧은 주소(/api/claude/img/…)만 남긴다 — 캐시에서 그려도 도구 칸·묶음 아래 그림 줄이 보이게
      return { ...b, content: b.content.map((x) => (x.type === 'text' ? { ...x, text: String(x.text).slice(0, 4000) } : x.type === 'image' && x.url ? { type: 'image', url: x.url } : { type: x.type })) };
    }
    if (b.type === 'image') {
      changed = true;
      return b.url ? { type: 'image', url: b.url } : { type: 'image' };
    }
    return b;
  });
  return changed ? { ...m, message: { ...m.message, content } } : m;
}

export async function getHistory(id) {
  return (await tx('readonly', (s) => s.get(id))) || null;
}

// total: 서버 기준 전체 메시지 수, start: messages[0] 의 위치
export async function putHistory(id, total, start, messages) {
  const cut = Math.max(0, messages.length - KEEP_MESSAGES);
  const rec = { id, total, start: start + cut, messages: messages.slice(cut).map(slim), at: Date.now() };
  await tx('readwrite', (s) => s.put(rec));
  prune();
}

// 이어 붙이기: 캐시 끝(total)과 서버가 준 start 가 맞을 때만
export async function appendHistory(id, data) {
  const cur = await getHistory(id);
  if (cur && data.start === cur.total) return putHistory(id, data.total, cur.start, cur.messages.concat(data.messages));
  return putHistory(id, data.total, data.start, data.messages);
}

export function dropHistory(id) {
  return tx('readwrite', (s) => s.delete(id));
}

let pruning = false;
async function prune() {
  if (pruning) return;
  pruning = true;
  const all = (await tx('readonly', (s) => s.getAll())) || [];
  if (all.length > KEEP_SESSIONS) {
    const old = all.sort((a, b) => b.at - a.at).slice(KEEP_SESSIONS);
    await tx('readwrite', (s) => old.forEach((r) => s.delete(r.id)));
  }
  pruning = false;
}
