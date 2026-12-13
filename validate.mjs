// Validates out1/ (or a given dir) against the bounty gates, and — the sharp check —
// replays the dashboard's own page code (app.js, extracted verbatim) against board.json:
// the page's recompute must land on the board's implied values, and the page's farm plans
// must be the same strings board.json carries.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const out = process.argv[2] ?? 'out1';
const snapshot = JSON.parse(readFileSync('../kit/input/snapshot.json', 'utf8'));
const board = JSON.parse(readFileSync(`${out}/board.json`, 'utf8'));
const dossier = JSON.parse(readFileSync(`${out}/dossier.json`, 'utf8'));

const failures = [];
const check = (ok, label) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) failures.push(label);
};

// ---- board shape ----
const rows = board.rows;
check(rows.length >= 100 && rows.length <= 4000, `board has ${rows.length} rows (100..4000)`);
const ranks = rows.map((r) => r.rank).sort((a, b) => a - b);
check(ranks.every((r, i) => r === i + 1), 'ranks are 1..N exactly once each');
const slugs = new Set(rows.map((r) => r.slug));
check(slugs.size === rows.length, 'slugs unique');
const snapSlugs = new Set(snapshot.protocols.map((p) => p.slug));
check(rows.every((r) => snapSlugs.has(r.slug)), 'every row slug is a snapshot protocol');
check(snapshot.watchlist.every((s) => slugs.has(s)), `watchlist covered ${snapshot.watchlist.filter((s) => slugs.has(s)).length}/${snapshot.watchlist.length}`);
check(rows.filter((r) => !snapshot.watchlist.includes(r.slug)).length >= 60, '>=60 rows outside the watchlist');
check(rows.every((r) => Number.isInteger(r.implied_value_usd) && r.implied_value_usd > 0 && r.implied_value_usd <= 1e14), 'implied values are positive integers <= 1e14');
check(rows.every((r, i) => i === 0 || r.implied_value_usd <= rows[i - 1].implied_value_usd), 'implied values non-increasing with rank');
check(!rows.every((r) => r.implied_value_usd === rows[0].implied_value_usd), 'implied values are not all equal');
check(rows.every((r) => Array.isArray(r.farm_steps) && r.farm_steps.length >= 3 && r.farm_steps.length <= 12), 'farm steps 3..12 per row');
const badSteps = rows.flatMap((r) => r.farm_steps.filter((s) => s.trim().length < 20 || s.trim().length > 600));
check(badSteps.length === 0, `farm step lengths 20..600 chars (${badSteps.length} bad)`);
check(rows.every((r) => r.farm_steps.every((s) => s === s.trim())), 'farm steps trimmed');

// ---- dossier ----
const dossierBytes = Buffer.byteLength(readFileSync(`${out}/dossier.json`, 'utf8'));
check(dossierBytes <= 1_500_000, `dossier.json ${dossierBytes} bytes (<= 1.5 MiB)`);
const textBytes = Buffer.byteLength(dossier.text ?? '', 'utf8');
check(textBytes <= 65_536, `dossier text ${textBytes} bytes (<= 65,536)`);
check(Array.isArray(dossier.images) && dossier.images.length >= 3, `dossier carries ${dossier.images.length} images`);
check(dossier.images.every((im) => Buffer.byteLength(im.base64, 'base64') <= 524_288), 'every dossier image <= 512 KiB');

// ---- dashboard: no network literals ----
const dash = ['index.html', 'app.css', 'app.js'].map((f) => readFileSync(`${out}/dashboard/${f}`, 'utf8'));
check(!dash.some((s) => /https?:\/\//.test(s)), 'no http:// or https:// in dashboard files');
const dashBytes = dash.reduce((n, s) => n + Buffer.byteLength(s, 'utf8'), 0);
check(dashBytes <= 4_194_304, `dashboard total ${dashBytes} bytes (<= 4 MiB)`);

// ---- replay the page's own code ----
const sandbox = { window: {} };
vm.runInNewContext(readFileSync(`${out}/data.js`, 'utf8'), sandbox);
const DATA = sandbox.window.RADAR;
const appjs = readFileSync('dashboard/app.js', 'utf8');
const start = appjs.indexOf('function impliedRaw');
const end = appjs.indexOf('// The watchlist is the snapshot');
if (start < 0 || end < 0) throw new Error('could not slice app.js model section');
const pageCode = appjs.slice(start, end);
const page = { window: { RADAR: DATA }, DATA };
vm.runInNewContext(`${pageCode}\nthis.__page = { impliedRaw, farmSteps };`, page);
const { impliedRaw, farmSteps } = page.__page;
// The page recomputes from DATA.rows (RadarRows, which carry the multiple on top); compare
// each against the board row of the same slug.
const boardBySlug = Object.fromEntries(rows.map((r) => [r.slug, r]));
let prev = Infinity;
let recomputeBad = 0;
for (const r of DATA.rows) {
  const raw = impliedRaw(r, DATA.model);
  const adjusted = Math.max(1, Math.min(raw, prev - 1));
  prev = adjusted;
  const boardRow = boardBySlug[r.slug];
  if (adjusted !== boardRow.implied_value_usd) {
    if (recomputeBad < 5) console.log(`  recompute mismatch ${r.slug}: page ${adjusted} vs board ${boardRow.implied_value_usd}`);
    recomputeBad++;
  }
}
let farmBad = 0;
for (const r of rows) {
  const steps = farmSteps(r);
  if (JSON.stringify(steps) !== JSON.stringify(r.farm_steps)) {
    if (farmBad < 3) {
      console.log(`  farm mismatch ${r.slug}:`);
      steps.forEach((s, i) => { if (s !== r.farm_steps[i]) console.log(`    page: ${s}\n    board: ${r.farm_steps[i]}`); });
    }
    farmBad++;
  }
}
check(recomputeBad === 0, `page recompute matches board implied values (${recomputeBad} mismatches)`);
check(farmBad === 0, `page farm plans match board farm_steps (${farmBad} mismatches)`);

console.log(failures.length === 0 ? '\nALL CHECKS PASSED' : `\n${failures.length} FAILURES:\n- ${failures.join('\n- ')}`);
process.exit(failures.length === 0 ? 0 : 1);
