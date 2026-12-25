const { test, expect } = require('@playwright/test');
const { mockSupabase } = require('./helpers/mock-supabase');
const iso = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);

test('desmovilizado con ficha: no sale en PM, contadores, programa ni vencimientos, y no se borra nada', async ({ page }) => {
  test.setTimeout(120000);
  const errores = []; page.on('pageerror', (e) => errores.push(e.message));
  await mockSupabase(page, { loginOk: true, role: 'admin', nombre: 'Admin Test' });
  const b = { tipo: 'Camion', modelo: 'Komatsu HD785-7', frecPM: 250, hrsDia: 12, fechaHorom: iso(0) };
  const TABLAS = {
    equipos: [
      { ...b, sigla: 'CN-9507', horomActual: 10880 },
      { ...b, sigla: 'CN-9503', horomActual: 23885, valorCompra: 783090000, numSerie: 'J30461' },
      { ...b, sigla: 'CF-9510', horomActual: 16461, tipo: 'Cargador Frontal' },
    ],
    flota_presencia: [{ sigla: 'CN-9503', hasta: iso(11), confirmado: false }, { sigla: 'CF-9510', hasta: iso(18), confirmado: true }],
  };
  const borrados = [];
  await page.route(/\/rest\/v1\/([a-z_]+)(\?.*)?$/, (route) => {
    const t = route.request().url().match(/\/rest\/v1\/([a-z_]+)/)[1], m = route.request().method();
    if (m === 'DELETE') borrados.push(t);
    if (m !== 'GET' || !TABLAS[t]) return route.fallback();
    const n = TABLAS[t].length;
    return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'content-range': '0-' + (n - 1) + '/' + n, 'access-control-expose-headers': 'content-range' }, body: JSON.stringify(TABLAS[t]) });
  });
  await page.goto('/');
  await page.waitForFunction(() => !!window._turnstileToken);
  await page.locator('#li_email').fill('admin@test.com');
  await page.locator('#li_pass').fill('claveCorrecta123');
  await expect(page.locator('#li_pass')).toHaveValue('claveCorrecta123', { timeout: 15000 });
  await page.locator('#li_btn').click();
  await expect(page.locator('#s-dash')).toHaveCount(1, { timeout: 15000 });
  await page.setViewportSize({ width: 1280, height: 900 });
  const r = await page.evaluate(async () => {
    const esp = (ms) => new Promise((x) => setTimeout(x, ms));
    for (let k = 0; k < 40 && !((S.g('eq') || []).length === 3 && (S.g('presencia') || []).length === 2); k++) await esp(500);
    const pres = S.g('presencia'); refreshAll(); go('dash'); await esp(1500);
    const out = { tabs: {} };
    out.header = document.getElementById('hs').textContent.replace(/\s+/g, ' ');
    window.verEquiposGrupo('todos'); await esp(300); out.modal = document.getElementById('mc').textContent; cm();
    for (const t of ['plan', 'sem', 'prg', 'gantt']) { go('plani'); await esp(700); planiSub(t); await esp(1200); out.tabs[t] = (document.getElementById('s-' + t) || {}).textContent || ''; }
    for (const t of ['dash', 'al', 'venc', 'torre', 'stk2']) { go(t); await esp(1200); out.tabs[t] = (document.getElementById('s-' + t) || {}).textContent || ''; }
    go('eq'); await esp(1200);
    out.tabla = [...document.querySelectorAll('#tbl-eq tr[data-sigla]')].map((x) => x.dataset.sigla);
    out.eqTexto = document.getElementById('s-eq').textContent;
    out.guardados = S.g('eq').map((e) => ({ s: e.sigla, e: e.estado, v: e.valorCompra, n: e.numSerie, h: e.horomActual }));
    out.prg = S.g('prg').map((p) => p.sigla).sort(); out.gantt = S.g('gantt').map((p) => p.sigla).sort();
    S.s('presencia', pres.map((p) => ({ ...p, hasta: null }))); C.recalcAll();
    out.vuelve = S.g('eq').map((e) => e.estado);
    return out;
  });
  expect(errores).toEqual([]);
  expect(borrados).toEqual([]);
  expect(r.header).toMatch(/1\s*Equipos/);
  expect(r.modal).toContain('CN-9507'); expect(r.modal).not.toMatch(/CN-9503|CF-9510/);
  for (const [t, txt] of Object.entries(r.tabs)) expect(txt, t).not.toMatch(/CN-9503|CF-9510/);
  for (const t of ['al', 'prg', 'gantt', 'venc']) expect(r.tabs[t], t).toContain('CN-9507');
  expect(r.tabla).toEqual(['CN-9507']);
  expect(r.eqTexto).toContain('Desmovilizados de faena'); expect(r.eqTexto).toContain('CN-9503'); expect(r.eqTexto).toContain('CF-9510');
  expect(r.guardados).toHaveLength(3);
  expect(r.guardados[1]).toEqual({ s: 'CN-9503', e: '⚫ DESMOVILIZADO', v: 783090000, n: 'J30461', h: 23885 });
  expect(r.prg).toEqual(['CF-9510', 'CN-9503', 'CN-9507']); expect(r.gantt).toEqual(['CF-9510', 'CN-9503', 'CN-9507']);
  for (const e of r.vuelve) expect(e).not.toContain('DESMOVILIZADO');
});
