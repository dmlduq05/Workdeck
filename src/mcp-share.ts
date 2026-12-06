// Workdeck 공유 폴더 MCP 서버 (stdio). 어떤 Claude Code 세션에서든 사용자 폰으로 파일을 보여 줄 수 있게 한다.
// Workdeck 이 연 세션에는 자동으로 붙는다 (src/claude.ts). 컴퓨터의 다른 Claude Code 에서도 쓰려면:
//   claude mcp add --scope user workdeck-share -- node <설치 폴더>/src/mcp-share.ts
import fs from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { shareDir, listShared, uniqueName, setNote, shareLink, kindOf } from './share-store.ts';

// 서버 안내문은 이 도구를 가진 모든 Claude 세션의 시스템 프롬프트에 들어간다.
const INSTRUCTIONS =
  '사용자는 휴대폰의 Workdeck 웹앱으로 결과를 본다. 이미지·영상·오디오·문서를 보여 줄 때는 share_file / share_text 로 공유한 뒤, ' +
  '답변 본문에 [share:파일이름] 을 적는다 (도구가 돌려준 실제 파일 이름 그대로, 따옴표·백틱 없이, 한 줄에 하나). ' +
  '폰 채팅에서는 그 자리에 이미지·영상 플레이어·파일 카드가 바로 보이고, 눌러서 크게 보거나 내려받을 수 있다. ' +
  '예: "나무 베기 동작입니다.\n[share:chop.mp4]". 이미 공유 폴더에 있는 파일(list_shared)은 다시 공유하지 않고 이름만 적어도 된다. ' +
  '이미지 여러 장은 [share:...] 를 한 줄에 하나씩 연달아 적으면 폰에서 카톡처럼 한 묶음(격자 + 전체 저장)으로 보인다. 시안·비교·스크린샷 여러 장은 묶어서 보여 준다.';

const server = new McpServer({ name: 'workdeck-share', version: '1.0.0' }, { instructions: INSTRUCTIONS });
const embedHint = (name: string) => `답변에 [share:${name}] 을 적으면 폰 채팅의 그 자리에 미리보기로 보입니다.`;

const text = (s: string) => ({ content: [{ type: 'text' as const, text: s }] });
const fail = (s: string) => ({ content: [{ type: 'text' as const, text: s }], isError: true });
const KB = (n: number) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');

server.registerTool(
  'share_file',
  {
    title: '폰으로 파일 공유',
    description:
      "Share a file on this computer to the user's phone (Workdeck web app → 공유 tab). Use it to show the user images, videos, " +
      'screenshots, renders, logs or documents you produced. The file is copied into the share folder and the phone gets a ' +
      'push notification. Returns a link the user can tap.',
    inputSchema: {
      path: z.string().describe('Absolute path of the file to share'),
      name: z.string().optional().describe('File name to show (defaults to the original name)'),
      note: z.string().optional().describe('Short note shown with the file and in the notification (Korean is fine)'),
    },
  },
  async ({ path: src, name, note }) => {
    const st = fs.statSync(src, { throwIfNoEntry: false });
    if (!st?.isFile()) return fail(`파일이 없습니다: ${src}`);
    const target = uniqueName(name || path.basename(src));
    // 메모를 먼저 써 두어야 서버가 새 파일을 알릴 때 같이 보낸다.
    if (note) setNote(target, note);
    fs.copyFileSync(src, path.join(shareDir, target));
    return text(`공유했습니다: ${target} (${KB(st.size)})\n${embedHint(target)}\n폰에서 열기: ${shareLink(target)}`);
  },
);

server.registerTool(
  'share_text',
  {
    title: '폰으로 글 공유',
    description:
      "Share text (markdown, code, a report, notes) to the user's phone as a file in the Workdeck share folder. " +
      'Markdown (.md) is rendered and code is syntax-highlighted in the phone viewer.',
    inputSchema: {
      name: z.string().describe('File name including extension, e.g. "report.md" or "snippet.py"'),
      content: z.string().describe('File content'),
      note: z.string().optional().describe('Short note shown with the file and in the notification'),
    },
  },
  async ({ name, content, note }) => {
    const target = uniqueName(name);
    if (note) setNote(target, note);
    fs.writeFileSync(path.join(shareDir, target), content, 'utf8');
    return text(`공유했습니다: ${target}\n${embedHint(target)}\n폰에서 열기: ${shareLink(target)}`);
  },
);

server.registerTool(
  'list_shared',
  {
    title: '공유 폴더 목록',
    description:
      'List files in the Workdeck share folder (newest first), with absolute paths. Files the user uploaded from the phone ' +
      'also appear here, so use the path with Read to look at them.',
    inputSchema: { limit: z.number().int().min(1).max(200).optional().describe('Max items (default 50)') },
  },
  async ({ limit }) => {
    const files = listShared().slice(0, limit ?? 50);
    if (!files.length) return text(`공유 폴더가 비어 있습니다 (${shareDir})`);
    const lines = files.map(
      (f) => `- ${f.name} · ${kindOf(f.name)} · ${KB(f.size)} · ${new Date(f.mtime).toLocaleString('ko-KR')}${f.note ? ' · ' + f.note : ''}\n  ${f.path}`,
    );
    return text(`공유 폴더: ${shareDir}\n${lines.join('\n')}`);
  },
);

await server.connect(new StdioServerTransport());
