const { test, expect } = require('@playwright/test');
const { mockSupabase, SB_URL } = require('./helpers/mock-supabase');
test('Equipos: tocar un equipo abre su historia completa, y se puede filtrar', async ({ page }) => {
  test.setTimeout(120000);
  const errores = []; page.on('pageerror', (e) => errores.push(e.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await mockSupabase(page, { loginOk: true, role: 'admin', nombre: 'Admin Test' });
  const T = {
    equipos: [{ sigla: 'CN-1', tipo: 'Camion', modelo: 'Komatsu HD785-7', frecPM: 250, hrsDia: 12, horomActual: 960, fechaHorom: new Date().toISOString().slice(0, 10) }],
    registros_pm: Array.from({ length: 35 }, (_, i) => ({ id: '33333333-3333-4333-8333-3333333333' + (10 + i), equipo: 'CN-1', tipoPM: 'PM1', fechaEntrada: '2025-0' + (1 + i % 9) + '-' + (10 + i % 18), horomReal: 100 + i })),
    correctivos: [{ id: '11111111-1111-4111-8111-111111111111', sigla: 'CN-1', fecha: '2026-08-02', tipo: 'Correctivo', estadoOT: 'Cerrada', sistema: 'Hidráulico', sintoma: 'fuga <b>x</b>' }],
  };
  for (const t in T) await page.route(`${SB_URL}/rest/v1/${t}?**`, (r) => r.request().method() !== 'GET' ? r.fallback() : r.fulfill({ status: 200, contentType: 'application/json', headers: { 'content-range': `0-${T[t].length - 1}/${T[t].length}` }, body: JSON.stringify(T[t]) }));
  await page.goto('/');
  await page.waitForFunction(() => !!window._turnstileToken);
  await page.locator('#li_email').fill('admin@test.com'); await page.locator('#li_pass').fill('claveCorrecta123'); await page.locator('#li_btn').click();
  await expect.poll(() => page.evaluate(() => (S.g('reg') || []).length), { timeout: 30000 }).toBe(35);
  await expect(page.locator('#s-eq')).toHaveCount(1, { timeout: 30000 }); await page.waitForTimeout(1500);
  await page.evaluate(() => window.go('eq'));
  await page.locator('#eqHistoria .eq-hist', { hasText: 'CN-1' }).click();
  const h = page.locator('#historiaEq');
  await expect(h).toContainText('Historia de CN-1');
  await expect(h.locator('.he-fila').first()).toContainText('fuga <b>x</b>');
  await expect(h.locator('.he-fila')).toHaveCount(30);
  await h.getByRole('button', { name: /Ver más/ }).click();
  await expect(h.locator('.he-fila')).toHaveCount(36);
  await h.getByRole('button', { name: /^Correctivos/ }).click();
  await expect(h.locator('.he-fila')).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  if (process.env.CAPTURA) { await h.getByRole('button', { name: /^Todo/ }).click(); await page.screenshot({ path: process.env.CAPTURA + '/ficha.png' }); await page.evaluate(() => window.go('eq')); await page.waitForTimeout(500); await page.screenshot({ path: process.env.CAPTURA + '/eq.png' }); }
  expect(errores).toEqual([]);
});
