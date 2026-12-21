// Danh sách đủ mọi tool MCP theo tên, kèm loại gợi ý (annotations) đúng của từng tool.
// Thêm, bớt hay đổi loại một tool thì phải sửa ở đây: test báo ngay nếu server lệch với danh sách này.
import { test } from 'node:test';
import assert from 'node:assert/strict';

// Loại → 4 cờ [readOnlyHint, destructiveHint, idempotentHint, openWorldHint].
const KIND = {
  read: [true, false, true, false], // chỉ đọc dữ liệu đã có trong app
  readWeb: [true, false, true, true], // chỉ đọc, lấy trực tiếp từ Facebook / Zalo / Google Maps
  write: [false, false, false, false], // tạo mới hoặc thay đổi trong app
  update: [false, false, true, false], // đặt trạng thái / sửa trong app; gọi lại cho cùng kết quả
  external: [false, false, false, true], // gọi AI, quét hoặc đồng bộ với bên ngoài; khách không thấy gì
  public: [false, true, false, true], // khách / công chúng thấy, không rút lại được
  remove: [false, true, true, false], // xoá / gộp trong app, không khôi phục được
  removeWeb: [false, true, true, true], // xoá cả bên Facebook / Zalo
};

const EXPECTED = {
  zalo: {
    read: ['zalo_accounts', 'zalo_thread', 'zalo_find', 'zalo_search', 'zalo_image', 'zalo_catalog', 'zalo_stickers'],
    external: ['zalo_inbox', 'zalo_history', 'zalo_relations', 'zalo_suggest', 'zalo_sync'],
    public: ['zalo_send', 'zalo_send_special', 'zalo_react', 'zalo_schedule', 'zalo_friend', 'zalo_group_create', 'zalo_campaign_run', 'zalo_phone_sync'],
    remove: ['zalo_delete', 'zalo_merge_tags'],
    update: ['zalo_mark', 'zalo_conversation', 'zalo_skip'],
    write: ['zalo_tags', 'zalo_save', 'zalo_scheduled', 'zalo_campaign'],
  },
  facebook: {
    readWeb: ['fb_overview', 'fb_thread', 'fb_insights', 'fb_growth'],
    external: ['fb_suggest_reply', 'fb_draft_post', 'fb_ideas', 'fb_idea_to_draft', 'fb_growth_run', 'fb_personal_draft', 'fb_series_create', 'fb_series_write'],
    public: ['fb_reply', 'fb_approve_post', 'fb_retry_post', 'fb_run_brain', 'fb_series_approve'],
    update: ['fb_set_status', 'fb_edit_post', 'fb_set_brain', 'fb_set_page', 'fb_personal_done', 'fb_series_update'],
    read: ['fb_posts', 'fb_brain', 'fb_series'],
    write: ['fb_create_post'],
    removeWeb: ['fb_delete_post'],
  },
  leads: {
    read: ['leads_accounts', 'leads_job', 'leads_radars', 'leads_list', 'leads_csv', 'leads_brain', 'leads_brain_run_status', 'leads_customers', 'leads_customers_csv'],
    readWeb: ['leads_groups', 'leads_maps_search'],
    external: ['leads_search_groups', 'leads_search_pages', 'leads_scan', 'leads_radar_run', 'leads_rewrite', 'leads_brain_run', 'leads_customer_pitch'],
    update: ['leads_save', 'leads_radar_update', 'leads_update', 'leads_brain_set', 'leads_save_results', 'leads_save_pages', 'leads_customer_update'],
    write: ['leads_radar_create', 'leads_customer_add'],
    remove: ['leads_radar_delete'],
    public: ['leads_reply'],
  },
  workflows: {
    read: ['wf_overview', 'wf_get', 'wf_sources', 'wf_template', 'wf_runs', 'wf_todos'],
    external: ['wf_ai_draft', 'wf_run'],
    write: ['wf_save'],
    update: ['wf_enable', 'wf_todo_done'],
    remove: ['wf_delete'],
  },
};

for (const [server, kinds] of Object.entries(EXPECTED)) {
  test(`${server}: đúng danh sách tool và đúng gợi ý từng tool`, async () => {
    const { SERVER } = await import(`../mcp/${server}-mcp.mjs`);
    const expected = Object.values(kinds).flat();
    assert.deepEqual(SERVER.tools.map((t) => t.name).sort(), [...expected].sort());
    for (const [kind, names] of Object.entries(kinds)) {
      for (const name of names) {
        const a = SERVER.tools.find((t) => t.name === name).annotations;
        assert.deepEqual([a.readOnlyHint, a.destructiveHint, a.idempotentHint, a.openWorldHint], KIND[kind], `${name} phải là ${kind}`);
      }
    }
  });
}

test('tổng cộng 98 tool, có chạy được (run) và schema đầu vào', async () => {
  const { SERVER } = await import('../mcp/all-mcp.mjs');
  assert.equal(SERVER.tools.length, Object.values(EXPECTED).flatMap((k) => Object.values(k).flat()).length);
  for (const t of SERVER.tools) {
    assert.equal(typeof t.run, 'function', t.name);
    assert.equal(t.inputSchema.type, 'object', t.name);
  }
});
