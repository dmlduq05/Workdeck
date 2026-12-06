import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.ts';

const file = path.join(config.dataDir, 'audit.log');

// 로그인, 명령 실행, 전원 조작 등 민감한 동작은 모두 여기 한 줄씩 남긴다.
export function audit(event: string, detail: Record<string, unknown> = {}) {
  const line = JSON.stringify({ t: new Date().toISOString(), event, ...detail });
  fs.appendFile(file, line + '\n', () => {});
}
