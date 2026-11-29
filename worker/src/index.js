// Cloudflare Worker: a tiny proxy between the workout tracker page and the Notion API.
// Secrets (set with `wrangler secret put`, never committed):
//   NOTION_TOKEN – internal integration key that has access to the "Workout log" database
//   PASSCODE     – shared passcode the tracker sends in the X-Passcode header
// Var (wrangler.toml): DATABASE_ID

const NOTION = 'https://api.notion.com/v1';
const NOTION_VERSION = '2022-06-28';
const ALLOWED_ORIGINS = [
  'https://vladyslavatokar.github.io',
  'http://localhost:8770',
  'http://127.0.0.1:8770',
];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PAGE_ID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;

const rt = s => ({ rich_text: s ? [{ text: { content: String(s).slice(0, 2000) } }] : [] });
const plain = p => (p?.rich_text || p?.title || []).map(t => t.plain_text).join('');

function toEntry(page) {
  const pr = page.properties || {};
  return {
    id: page.id,
    date: pr.Date?.date?.start?.slice(0, 10) || null,
    name: plain(pr.Name),
    type: pr.Type?.select?.name || '',
    color: pr.Type?.select?.color || 'default',
    act: plain(pr.Key),
    emoji: plain(pr.Emoji) || (page.icon?.type === 'emoji' ? page.icon.emoji : ''),
    note: plain(pr.Details),
  };
}

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin') || '';
    const cors = {
      'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
      'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type,X-Passcode',
      'Access-Control-Max-Age': '86400',
      'Vary': 'Origin',
    };
    const json = (data, status = 200) =>
      new Response(JSON.stringify(data), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (!env.PASSCODE || req.headers.get('X-Passcode') !== env.PASSCODE) return json({ error: 'Wrong passcode' }, 401);
    if (!env.NOTION_TOKEN) return json({ error: 'NOTION_TOKEN is not set on the Worker' }, 500);

    const notion = async (path, method = 'GET', body) => {
      const r = await fetch(NOTION + path, {
        method,
        headers: {
          Authorization: `Bearer ${env.NOTION_TOKEN}`,
          'Notion-Version': NOTION_VERSION,
          'Content-Type': 'application/json',
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw Object.assign(new Error(data.message || `Notion ${r.status}`), { status: r.status, code: data.code });
      return data;
    };

    const url = new URL(req.url);
    const [resource, id] = url.pathname.split('/').filter(Boolean);
    if (resource !== 'entries') return json({ error: 'Not found' }, 404);
    if (id && !PAGE_ID.test(id)) return json({ error: 'Bad id' }, 400);

    try {
      // List entries in a date range
      if (req.method === 'GET' && !id) {
        const from = url.searchParams.get('from'), to = url.searchParams.get('to');
        if (!DATE.test(from || '') || !DATE.test(to || '')) return json({ error: 'from and to (YYYY-MM-DD) are required' }, 400);
        const entries = [];
        let cursor;
        do {
          const d = await notion(`/databases/${env.DATABASE_ID}/query`, 'POST', {
            filter: { and: [
              { property: 'Date', date: { on_or_after: from } },
              { property: 'Date', date: { on_or_before: to } },
            ] },
            sorts: [{ timestamp: 'created_time', direction: 'ascending' }],
            page_size: 100,
            ...(cursor ? { start_cursor: cursor } : {}),
          });
          d.results.forEach(p => entries.push(toEntry(p)));
          cursor = d.has_more ? d.next_cursor : null;
        } while (cursor);
        return json({ entries: entries.filter(e => e.date) });
      }

      // Create an entry
      if (req.method === 'POST' && !id) {
        const b = await req.json();
        if (!DATE.test(b.date || '') || !b.name) return json({ error: 'date and name are required' }, 400);
        const name = String(b.name).slice(0, 100);
        const page = {
          parent: { database_id: env.DATABASE_ID },
          properties: {
            Name: { title: [{ text: { content: name } }] },
            Date: { date: { start: b.date } },
            Type: { select: { name: name.replace(/,/g, ' ') } },
            Details: rt(b.note),
            Emoji: rt(b.emoji),
            Key: rt(b.act),
          },
        };
        let created;
        try {
          created = await notion('/pages', 'POST', b.emoji ? { ...page, icon: { type: 'emoji', emoji: b.emoji } } : page);
        } catch (e) {
          if (e.status !== 400 || !b.emoji) throw e;
          created = await notion('/pages', 'POST', page); // emoji Notion doesn't accept as an icon
        }
        return json(toEntry(created), 201);
      }

      // Update details
      if (req.method === 'PATCH' && id) {
        const b = await req.json();
        return json(toEntry(await notion(`/pages/${id}`, 'PATCH', { properties: { Details: rt(b.note) } })));
      }

      // Delete = move the row to Notion's trash (recoverable there)
      if (req.method === 'DELETE' && id) {
        await notion(`/pages/${id}`, 'PATCH', { archived: true });
        return json({ ok: true });
      }

      return json({ error: 'Not found' }, 404);
    } catch (e) {
      return json({ error: e.message }, e.status === 404 ? 404 : 502);
    }
  },
};
