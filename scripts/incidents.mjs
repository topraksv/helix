#!/usr/bin/env node
// What broke, for the person who can do something about it: reads the
// first-party `diagnostic_events` (PII-free, captured by
// `src/services/diagnostics.ts`) that nothing else surfaces.
// Needs the service-role key, not the shipped anon key: RLS shows a client key
// one account's rows. It stays in the environment, never in the tree.
//
//   SUPABASE_SERVICE_ROLE_KEY=… node scripts/incidents.mjs [--days 7] [--html]
//
// `--html` writes a local page into `.claude/state/` (unpublished: other
// people's failures at one moment) and opens it.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const days = Number(process.argv[process.argv.indexOf("--days") + 1]) || 7;
const wantHtml = process.argv.includes("--html");

const env = Object.fromEntries(
  readFileSync(join(root, ".env"), "utf8")
    .split("\n")
    .filter((line) => line.includes("=") && !line.trim().startsWith("#"))
    .map((line) => [line.slice(0, line.indexOf("=")).trim(), line.slice(line.indexOf("=") + 1).trim()]),
);
const url = env.EXPO_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url) {
  console.error("No EXPO_PUBLIC_SUPABASE_URL in .env — this project has no cloud half configured.");
  process.exit(1);
}
if (!key) {
  console.error(
    "SUPABASE_SERVICE_ROLE_KEY is not set.\n" +
      "  Supabase dashboard → Project Settings → API → service_role (secret).\n" +
      "  Export it for the one command; never write it into a file this repository can see.",
  );
  process.exit(1);
}

const since = new Date(Date.now() - days * 86_400_000).toISOString();
const get = async (path) => {
  const response = await fetch(`${url}/rest/v1/${path}`, {
    headers: { apikey: key, authorization: `Bearer ${key}` },
  });
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return response.json();
};

const events = await get(
  `diagnostic_events?select=occurred_at,scope,severity,code,error_name,fingerprint,user_id&occurred_at=gte.${since}&order=occurred_at.desc`,
);

// By fingerprint: the same fault arriving 40 times is one thing to fix.
const groups = new Map();
for (const event of events) {
  const id = `${event.scope}|${event.code}|${event.error_name ?? ""}|${event.fingerprint ?? ""}`;
  const group = groups.get(id) ?? { ...event, count: 0, users: new Set(), last: event.occurred_at, first: event.occurred_at };
  group.count += 1;
  group.users.add(event.user_id);
  if (event.occurred_at > group.last) group.last = event.occurred_at;
  if (event.occurred_at < group.first) group.first = event.occurred_at;
  groups.set(id, group);
}
const ranked = [...groups.values()].sort((a, b) => b.users.size - a.users.size || b.count - a.count);

if (events.length === 0) {
  console.log(`No incidents in the last ${days} day(s).`);
} else {
  console.log(`${events.length} incident(s) in ${days} day(s), ${groups.size} distinct:\n`);
  console.log("  hits  people  last                 severity  scope / code            error");
  for (const g of ranked) {
    console.log(
      `  ${String(g.count).padStart(4)}  ${String(g.users.size).padStart(6)}  ${g.last.slice(0, 16).replace("T", " ")}  ` +
        `${g.severity.padEnd(8)}  ${`${g.scope} / ${g.code}`.padEnd(22)}  ${g.error_name ?? "—"}`,
    );
  }
}

const feedback = await get(`feedback_reports?select=created_at,kind&created_at=gte.${since}&order=created_at.desc`).catch(
  () => null,
);
if (feedback?.length && !wantHtml) {
  console.log(`\n${feedback.length} feedback report(s) in the same window; read them in the dashboard.`);
}

if (wantHtml) {
  // People are numbered, not named: an account id in a local file is still one.
  const people = new Map();
  const person = (id) => {
    if (!people.has(id)) people.set(id, people.size + 1);
    return people.get(id);
  };
  for (const event of events) person(event.user_id);

  const usage = await get(
    `usage_counters?select=day,screen,count&day=gte.${since.slice(0, 10)}&order=day.desc`,
  ).catch(() => null);

  const byDay = new Map();
  const byScope = new Map();
  for (const event of events) {
    const day = event.occurred_at.slice(0, 10);
    const bucket = byDay.get(day) ?? { error: 0, warning: 0 };
    bucket[event.severity === "error" ? "error" : "warning"] += 1;
    byDay.set(day, bucket);
    byScope.set(event.scope, (byScope.get(event.scope) ?? 0) + 1);
  }
  const dayRows = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const day = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
    dayRows.push([day, byDay.get(day) ?? { error: 0, warning: 0 }]);
  }
  const peakDay = Math.max(1, ...dayRows.map(([, b]) => b.error + b.warning));

  const screens = new Map();
  for (const row of usage ?? []) screens.set(row.screen, (screens.get(row.screen) ?? 0) + row.count);
  const topScreens = [...screens.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
  const peakScreen = Math.max(1, ...topScreens.map(([, n]) => n));

  const errors = events.filter((e) => e.severity === "error").length;
  const verdict = errors === 0
    ? { tone: "ok", text: "Hata seviyesinde hiçbir olay yok." }
    : ranked[0].users.size > 1
      ? { tone: "bad", text: `En yaygın arıza ${ranked[0].users.size} kişiyi etkiledi: ${ranked[0].scope}` }
      : { tone: "warn", text: `${errors} hata, hepsi tek kişide. En sonuncusu: ${ranked[0].scope}` };

  const esc = (value) => String(value ?? "—").replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[c]);
  const nice = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)} ${iso.slice(11, 16)}`;
  const label = { network: "ağ", auth: "oturum", database: "veritabanı", validation: "doğrulama", cancelled: "iptal", unknown: "bilinmiyor" };

  const page = `<!doctype html><html lang="tr"><meta charset="utf-8">
<title>Helix · son ${days} gün</title><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
:root{
  --bg:#f4f6f5;--card:#fff;--ink:#16211d;--muted:#66756f;--line:#e4eae7;--soft:#f0f4f2;
  --ok:#2f7d5d;--warn:#b7791f;--bad:#b3261e;--accent:#3f6f5f;
}
@media(prefers-color-scheme:dark){:root{
  --bg:#101513;--card:#18201d;--ink:#e9efec;--muted:#93a49d;--line:#26302c;--soft:#1e2724;
  --ok:#6cc59a;--warn:#e0a23c;--bad:#f2b8b5;--accent:#8fc4b0;
}}
*{box-sizing:border-box}
body{margin:0;padding:32px 24px 56px;background:var(--bg);color:var(--ink);
  font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased}
.wrap{max-width:980px;margin:0 auto}
header{margin-bottom:24px}
h1{font-size:24px;margin:0 0 6px;letter-spacing:-.01em}
.meta{color:var(--muted);font-size:13px;margin:0}
.verdict{margin:18px 0 26px;padding:14px 18px;border-radius:12px;font-weight:600;font-size:15px;border:1px solid var(--line)}
.verdict.ok{background:color-mix(in srgb,var(--ok) 12%,transparent);color:var(--ok)}
.verdict.warn{background:color-mix(in srgb,var(--warn) 14%,transparent);color:var(--warn)}
.verdict.bad{background:color-mix(in srgb,var(--bad) 14%,transparent);color:var(--bad)}
h2{font-size:13px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);margin:32px 0 12px;font-weight:700}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:12px}
.stat{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px 18px}
.stat b{display:block;font-size:30px;line-height:1.1;letter-spacing:-.02em}
.stat span{color:var(--muted);font-size:12px}
.panel{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:18px}
.chart{display:flex;gap:8px;align-items:flex-end;height:120px}
.scale{float:right;font-size:11px;color:var(--muted);margin-top:-4px}
.col{flex:1;display:flex;flex-direction:column;justify-content:flex-end;gap:2px;height:100%;position:relative}
.col i{display:block;border-radius:3px;width:100%;max-width:44px;margin:0 auto}
.col i.e{background:var(--bad)}.col i.w{background:var(--warn)}
.col u{position:absolute;bottom:-20px;left:0;right:0;text-align:center;font-size:10px;color:var(--muted);text-decoration:none}
.legend{display:flex;gap:16px;margin-top:28px;font-size:12px;color:var(--muted)}
.legend s{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:6px;text-decoration:none}
.rows{display:flex;flex-direction:column;gap:10px}
.row{display:grid;grid-template-columns:1fr auto;gap:12px;align-items:center}
.bar{background:var(--soft);border-radius:6px;height:26px;position:relative;overflow:hidden}
.bar i{position:absolute;inset:0 auto 0 0;background:color-mix(in srgb,var(--accent) 35%,transparent);border-radius:6px}
.bar span{position:relative;padding:0 10px;line-height:26px;font-size:13px}
.num{font-variant-numeric:tabular-nums;color:var(--muted);font-size:13px}
table{width:100%;border-collapse:collapse;background:var(--card);border:1px solid var(--line);border-radius:14px;overflow:hidden}
th,td{padding:12px 14px;text-align:left;border-bottom:1px solid var(--line);font-size:13px}
th{color:var(--muted);font-weight:600;font-size:11px;text-transform:uppercase;letter-spacing:.05em}
tr:last-child td{border-bottom:0}
.chip{display:inline-block;padding:2px 9px;border-radius:999px;font-size:11px;font-weight:700}
.chip.error{background:color-mix(in srgb,var(--bad) 16%,transparent);color:var(--bad)}
.chip.warning{background:color-mix(in srgb,var(--warn) 18%,transparent);color:var(--warn)}
.who{font-variant-numeric:tabular-nums}
code{background:var(--soft);padding:2px 7px;border-radius:5px;font-size:12px;font-family:ui-monospace,SFMono-Regular,monospace}
.empty{color:var(--muted);font-size:13px;padding:14px 0}
</style>
<div class="wrap">
<header>
  <h1>Son ${days} günde ne oldu</h1>
  <p class="meta">${new Date().toLocaleString("tr-TR")} · ${people.size} kişi · ${events.length} olay · anonim</p>
</header>

<div class="verdict ${verdict.tone}">${esc(verdict.text)}</div>

<div class="stats">
  <div class="stat"><b>${errors}</b><span>hata</span></div>
  <div class="stat"><b>${events.length - errors}</b><span>uyarı</span></div>
  <div class="stat"><b>${groups.size}</b><span>farklı arıza</span></div>
  <div class="stat"><b>${people.size}</b><span>etkilenen kişi</span></div>
  <div class="stat"><b>${screens.size || "—"}</b><span>açılan ekran</span></div>
</div>

<h2>Günlere göre</h2>
<div class="panel">
  <div class="scale">en yoğun gün: ${peakDay} olay</div>
  <div class="chart">
    ${dayRows.map(([day, b]) => `<div class="col" title="${day}: ${b.error} hata, ${b.warning} uyarı">
      ${b.error ? `<i class="e" style="height:${Math.round((b.error / peakDay) * 96)}px"></i>` : ""}
      ${b.warning ? `<i class="w" style="height:${Math.round((b.warning / peakDay) * 96)}px"></i>` : ""}
      <u>${day.slice(8, 10)}</u>
    </div>`).join("")}
  </div>
  <div class="legend"><span><s style="background:var(--bad)"></s>hata</span><span><s style="background:var(--warn)"></s>uyarı</span></div>
</div>

<h2>En çok açılan ekranlar</h2>
<div class="panel">
  ${topScreens.length === 0
    ? `<p class="empty">Henüz ekran sayacı yok.</p>`
    : `<div class="rows">${topScreens.map(([screen, n]) => `<div class="row">
        <div class="bar"><i style="width:${Math.round((n / peakScreen) * 100)}%"></i><span>${esc(screen)}</span></div>
        <div class="num">${n}</div>
      </div>`).join("")}</div>`}
</div>

<h2>Hata nerede çıkıyor</h2>
<div class="panel">
  ${byScope.size === 0 ? `<p class="empty">Hiç olay yok.</p>` : `<div class="rows">${[...byScope.entries()].sort((a, b) => b[1] - a[1]).map(([scope, n]) => `<div class="row">
      <div class="bar"><i style="width:${Math.round((n / Math.max(...byScope.values())) * 100)}%"></i><span><code>${esc(scope)}</code></span></div>
      <div class="num">${n}</div>
    </div>`).join("")}</div>`}
</div>

<h2>Arızalar — kaç kişiyi etkilediğine göre</h2>
${ranked.length === 0 ? `<div class="panel"><p class="empty">Hiç arıza yok.</p></div>` : `<table>
  <tr><th>Seviye</th><th>Nerede</th><th>Ne</th><th>Kişi</th><th>Kez</th><th>İlk</th><th>Son</th></tr>
  ${ranked.map((g) => `<tr>
    <td><span class="chip ${g.severity}">${g.severity === "error" ? "hata" : "uyarı"}</span></td>
    <td><code>${esc(g.scope)}</code></td>
    <td>${esc(g.error_name ?? label[g.code] ?? g.code)}</td>
    <td class="who">${g.users.size} <span class="num">(${[...g.users].map((u) => `#${person(u)}`).join(" ")})</span></td>
    <td class="num">${g.count}</td>
    <td class="num">${nice(g.first)}</td>
    <td class="num">${nice(g.last)}</td>
  </tr>`).join("")}
</table>`}

${feedback?.length ? `<h2>Geri bildirim</h2><div class="panel"><p class="empty">${feedback.length} rapor bu pencerede — metinleri Supabase panelinde.</p></div>` : ""}
</div>
</html>`;
  const out = new URL("../state/incidents.html", import.meta.url).pathname;
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, page);
  console.log(`Wrote ${out}`);
  execFile("open", [out], () => {});
}
