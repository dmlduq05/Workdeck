import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isWin } from './config.ts';

// ffmpeg 는 없어도 된다 (폰에서 올린 영상을 Claude 가 볼 때만 씀).
// Windows: winget 으로 깐 ffmpeg 는 PATH 갱신 전에 켜진 프로세스(작업 스케줄러 등)에서 안 보일 수 있어 WinGet 위치도 직접 찾는다.
// macOS: LaunchAgent 로 뜬 서버는 PATH 가 짧다 (/usr/bin:/bin…). Homebrew 위치도 직접 본다.
function locate(): string | null {
  const exe = isWin ? 'ffmpeg.exe' : 'ffmpeg';
  const extra = isWin ? [] : ['/opt/homebrew/bin', '/usr/local/bin'];
  for (const dir of [...(process.env.PATH ?? '').split(path.delimiter), ...extra]) {
    const p = path.join(dir, exe);
    if (dir && fs.existsSync(p)) return p;
  }
  if (!isWin) return null;
  const local = process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local');
  const link = path.join(local, 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe');
  if (fs.existsSync(link)) return link;
  const pkgs = path.join(local, 'Microsoft', 'WinGet', 'Packages');
  try {
    for (const pkg of fs.existsSync(pkgs) ? fs.readdirSync(pkgs) : []) {
      if (!/ffmpeg/i.test(pkg)) continue;
      for (const sub of fs.readdirSync(path.join(pkgs, pkg))) {
        const p = path.join(pkgs, pkg, sub, 'bin', 'ffmpeg.exe');
        if (fs.existsSync(p)) return p;
      }
    }
  } catch {}
  return null;
}

export const ffmpegPath = locate();

// Claude 세션도 영상 첨부를 볼 때 ffmpeg 를 쓰므로 자식 프로세스 PATH 에도 넣어 둔다.
if (ffmpegPath) {
  const dir = path.dirname(ffmpegPath);
  const parts = (process.env.PATH ?? '').split(path.delimiter);
  const same = (p: string) => (isWin ? p.toLowerCase() === dir.toLowerCase() : p === dir);
  if (!parts.some(same)) process.env.PATH = [dir, ...parts].join(path.delimiter);
}
