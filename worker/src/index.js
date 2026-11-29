// Cloudflare Worker: a tiny proxy between the workout tracker page and the Notion API.
// Secrets (set with `wrangler secret put`, never committed):
//   NOTION_TOKEN – internal integration key with access to the three databases
//   PASSCODE     – shared passcode the tracker sends in the X-Passcode header
// Vars (wrangler.toml): DATABASE_ID (Workout log), CHALLENGES_DB_ID, TYPES_DB_ID
//
// Routes: /entries, /challenges, /types — GET list, POST create, PATCH /:id update, DELETE /:id (to Notion trash)

const NOTION = 'https://api.notion.com/v1';
const NOTION_VERSION = '2022-06-28';
const ALLOWED_ORIGINS = [
  'https://vladyslavatokar.github.io',
  'http://localhost:8770',
  'http://127.0.0.1:8770',
];
const COLORS = ['blue', 'purple', 'orange', 'green', 'pink', 'red', 'yellow', 'brown', 'gray'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PAGE_ID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;

const rt = s => ({ rich_text: s ? [{ text: { content: String(s).slice(0, 2000) } }] : [] });
const plain = p => (p?.rich_text || p?.title || []).map(t => t.plain_text).join('');
const title = s => ({ title: [{ text: { content: String(s).slice(0, 200) } }] });
const select = s => ({ select: s ? { name: String(s).replace(/,/g, ' ').slice(0, 100) } : null });
const num = v => { const n = Number(v); return { number: Number.isFinite(n) && n > 0 ? n : null }; };
// a named colour or any #rrggbb from the colour picker; stored as text in Notion
const color = c => (COLORS.includes(c) || /^#[0-9a-f]{6}$/i.test(c || '') ? String(c).toLowerCase() : null);
const readColor = p => plain(p) || p?.select?.name || '';

// time is seconds in the tracker and "h:mm:ss" / "m:ss" text in Notion
const pad = n => String(n).padStart(2, '0');
function fmtTime(sec) {
  if (!(sec > 0)) return '';
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}
function parseTime(t) {
  const p = String(t || '').trim().split(':').map(Number);
  if (!p.length || p.some(x => !Number.isFinite(x))) return null;
  const sec = p.length === 1 ? p[0] * 60 : p.length === 2 ? p[0] * 60 + p[1] : p[0] * 3600 + p[1] * 60 + p[2];
  return sec > 0 ? sec : null;
}
const fmtPace = (sec, km) => (sec > 0 && km > 0 ? `${fmtTime(sec / km)} /km` : '');

// ---------- entries ----------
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
    sub: pr.Subtype?.select?.name || '',
    km: pr.Distance?.number || null,
    time: parseTime(plain(pr.Time)),
  };
}
// the fields that can change after creation
function entryDetailProps(b) {
  const km = Number(b.km) > 0 ? Math.round(Number(b.km) * 100) / 100 : null;
  const time = Number(b.time) > 0 ? Math.round(Number(b.time)) : null;
  return {
    Details: rt(b.note),
    Subtype: select(b.sub),
    Distance: num(km),
    Time: rt(fmtTime(time)),
    Pace: rt(fmtPace(time, km)),
  };
}

// ---------- challenges ----------
function toChallenge(page) {
  const pr = page.properties || {};
  return {
    id: page.id,
    title: plain(pr.Name),
    desc: plain(pr.Description),
    start: pr.Start?.date?.start?.slice(0, 10) || null,
    duration: pr.Duration?.number || null,
    unit: pr.Unit?.select?.name || 'days',
    mode: pr.Frequency?.select?.name === 'Times per week' ? 'weekly' : 'daily',
    perWeek: pr['Times per week']?.number || 3,
    acts: plain(pr.Keys).split(',').map(s => s.trim()).filter(Boolean),
    actNames: (pr.Activities?.multi_select || []).map(o => o.name),
    color: readColor(pr.Color),
  };
}
function challengeProps(b) {
  const name = String(b.title || '').trim();
  const duration = Math.round(Number(b.duration));
  const perWeek = Math.round(Number(b.perWeek));
  if (!name || !DATE.test(b.start || '') || !(duration >= 1 && duration <= 1000)) return null;
  const weekly = b.mode === 'weekly';
  if (weekly && !(perWeek >= 1 && perWeek <= 7)) return null;
  const names = (Array.isArray(b.actNames) ? b.actNames : []).map(n => String(n).replace(/,/g, ' ').slice(0, 100)).filter(Boolean);
  return {
    Name: title(name),
    Description: rt(b.desc),
    Start: { date: { start: b.start } },
    Duration: { number: duration },
    Unit: select(['days', 'weeks', 'months'].includes(b.unit) ? b.unit : 'days'),
    Frequency: select(weekly ? 'Times per week' : 'Every day'),
    'Times per week': { number: weekly ? perWeek : null },
    Activities: { multi_select: [...new Set(names)].map(n => ({ name: n })) },
    Keys: rt((Array.isArray(b.acts) ? b.acts : []).join(',')),
    Color: rt(color(b.color)),
  };
}

// ---------- workout types ----------
function toType(page) {
  const pr = page.properties || {};
  return {
    pid: page.id,
    id: plain(pr.Key),
    name: plain(pr.Name),
    emoji: plain(pr.Emoji),
    color: readColor(pr.Color) || 'gray',
    note: plain(pr['Default details']),
    pace: !!pr['Tracks pace']?.checkbox,
    subs: plain(pr.Subtypes).split(',').map(s => s.trim()).filter(Boolean),
    order: pr.Order?.number ?? 999,
    hidden: !!pr.Hidden?.checkbox,
  };
}
function typeProps(b) {
  const name = String(b.name || '').trim();
  if (!name || !String(b.id || '').trim()) return null;
  return {
    Name: title(name),
    Key: rt(String(b.id).slice(0, 100)),
    Emoji: rt(String(b.emoji || '').slice(0, 16)),
    Color: rt(color(b.color) || 'gray'),
    'Default details': rt(b.note),
    'Tracks pace': { checkbox: !!b.pace },
    Subtypes: rt((Array.isArray(b.subs) ? b.subs : []).map(s => String(s).replace(/,/g, ' ').trim()).filter(Boolean).join(', ')),
    Order: { number: Number.isFinite(Number(b.order)) ? Number(b.order) : null },
    Hidden: { checkbox: !!b.hidden },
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
    const queryAll = async (db, query) => {
      const out = [];
      let cursor;
      do {
        const d = await notion(`/databases/${db}/query`, 'POST', { ...query, page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) });
        out.push(...d.results);
        cursor = d.has_more ? d.next_cursor : null;
      } while (cursor);
      return out;
    };
    const trash = async id => { await notion(`/pages/${id}`, 'PATCH', { archived: true }); return json({ ok: true }); };

    const url = new URL(req.url);
    const [resource, id] = url.pathname.split('/').filter(Boolean);
    if (id && !PAGE_ID.test(id)) return json({ error: 'Bad id' }, 400);
    const { method } = req;

    try {
      if (resource === 'entries') {
        if (method === 'GET' && !id) {
          const from = url.searchParams.get('from'), to = url.searchParams.get('to');
          if (!DATE.test(from || '') || !DATE.test(to || '')) return json({ error: 'from and to (YYYY-MM-DD) are required' }, 400);
          const pages = await queryAll(env.DATABASE_ID, {
            filter: { and: [{ property: 'Date', date: { on_or_after: from } }, { property: 'Date', date: { on_or_before: to } }] },
            sorts: [{ timestamp: 'created_time', direction: 'ascending' }],
          });
          return json({ entries: pages.map(toEntry).filter(e => e.date) });
        }
        if (method === 'POST' && !id) {
          const b = await req.json();
          if (!DATE.test(b.date || '') || !b.name) return json({ error: 'date and name are required' }, 400);
          const name = String(b.name).slice(0, 100);
          const page = {
            parent: { database_id: env.DATABASE_ID },
            properties: { Name: title(name), Date: { date: { start: b.date } }, Type: select(name), Emoji: rt(b.emoji), Key: rt(b.act), ...entryDetailProps(b) },
          };
          let created;
          try {
            created = await notion('/pages', 'POST', b.emoji ? { ...page, icon: { type: 'emoji', emoji: b.emoji } } : page);
          } catch (e) {
            if (e.status !== 400 || !b.emoji) throw e;
            created = await notion('/pages', 'POST', page); // an emoji Notion doesn't accept as an icon
          }
          return json(toEntry(created), 201);
        }
        if (method === 'PATCH' && id) return json(toEntry(await notion(`/pages/${id}`, 'PATCH', { properties: entryDetailProps(await req.json()) })));
        if (method === 'DELETE' && id) return trash(id);
      }

      if (resource === 'challenges') {
        if (!env.CHALLENGES_DB_ID) return json({ error: 'CHALLENGES_DB_ID is not set on the Worker' }, 500);
        if (method === 'GET' && !id) {
          const pages = await queryAll(env.CHALLENGES_DB_ID, { sorts: [{ property: 'Start', direction: 'ascending' }] });
          return json({ challenges: pages.map(toChallenge) });
        }
        if ((method === 'POST' && !id) || (method === 'PATCH' && id)) {
          const properties = challengeProps(await req.json());
          if (!properties) return json({ error: 'title, start, duration (1-1000) and times per week (1-7) are required' }, 400);
          const page = id
            ? await notion(`/pages/${id}`, 'PATCH', { properties })
            : await notion('/pages', 'POST', { parent: { database_id: env.CHALLENGES_DB_ID }, properties });
          return json(toChallenge(page), id ? 200 : 201);
        }
        if (method === 'DELETE' && id) return trash(id);
      }

      if (resource === 'types') {
        if (!env.TYPES_DB_ID) return json({ error: 'TYPES_DB_ID is not set on the Worker' }, 500);
        if (method === 'GET' && !id) {
          const pages = await queryAll(env.TYPES_DB_ID, { sorts: [{ property: 'Order', direction: 'ascending' }] });
          return json({ types: pages.map(toType).filter(t => t.id && t.name) });
        }
        if ((method === 'POST' && !id) || (method === 'PATCH' && id)) {
          const properties = typeProps(await req.json());
          if (!properties) return json({ error: 'name and id are required' }, 400);
          const page = id
            ? await notion(`/pages/${id}`, 'PATCH', { properties })
            : await notion('/pages', 'POST', { parent: { database_id: env.TYPES_DB_ID }, properties });
          return json(toType(page), id ? 200 : 201);
        }
        if (method === 'DELETE' && id) return trash(id);
      }

      return json({ error: 'Not found' }, 404);
    } catch (e) {
      return json({ error: e.message }, e.status === 404 ? 404 : 502);
    }
  },
};
