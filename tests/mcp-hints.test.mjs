// Mọi tool MCP phải có đủ 4 gợi ý (annotations) dạng boolean, và tool chỉ đọc thì không thể là destructive.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SERVERS = ['facebook', 'leads', 'workflows', 'zalo'];
const KEYS = ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'];

function listTools(name) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [fileURLToPath(new URL(`../mcp/${name}-mcp.mjs`, import.meta.url))], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (c) => {
      out += c;
      const line = out.split('\n').find((l) => l.trim());
      if (out.includes('\n') && line) { p.kill(); try { resolve(JSON.parse(line).result.tools); } catch (e) { reject(e); } }
    });
    p.stderr.on('data', (c) => { err += c; });
    p.on('exit', (code) => { if (code) reject(new Error(`${name}: ${err}`)); });
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n');
  });
}

for (const name of SERVERS) {
  test(`${name}: mọi tool có đủ 4 gợi ý`, async () => {
    const tools = await listTools(name);
    assert.ok(tools.length > 0);
    for (const t of tools) {
      for (const k of KEYS) assert.equal(typeof t.annotations?.[k], 'boolean', `${t.name}.${k}`);
      if (t.annotations.readOnlyHint) assert.equal(t.annotations.destructiveHint, false, t.name);
    }
  });
}

test('tool gửi công khai / xoá được đánh dấu destructive', async () => {
  const all = (await Promise.all(SERVERS.map(listTools))).flat();
  const hint = Object.fromEntries(all.map((t) => [t.name, t.annotations]));
  for (const n of ['fb_reply', 'fb_approve_post', 'fb_delete_post', 'leads_reply', 'leads_radar_delete', 'wf_delete', 'zalo_send', 'zalo_delete'])
    assert.equal(hint[n].destructiveHint, true, n);
});

test('all: gộp đủ tool của 4 server, không trùng tên', async () => {
  const parts = (await Promise.all(SERVERS.map(listTools))).flat().map((t) => t.name).sort();
  const all = (await listTools('all')).map((t) => t.name).sort();
  assert.deepEqual(all, parts);
  assert.equal(new Set(all).size, all.length);
});

// Glama (TDQS) chấm mô tả: tool phải nói đủ làm gì / khi nào dùng, và mọi tham số phải có giải thích.
for (const name of SERVERS) {
  test(`${name}: mọi tool và tham số có mô tả`, async () => {
    for (const t of await listTools(name)) {
      assert.ok(t.description.length >= 100, `${t.name}: mô tả quá ngắn (${t.description.length})`);
      for (const [k, v] of Object.entries(t.inputSchema.properties || {}))
        assert.ok(v.description?.trim(), `${t.name}.${k}: thiếu mô tả`);
    }
  });
}
