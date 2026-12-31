const { test, expect } = require('@playwright/test');
const { mockSupabase } = require('./helpers/mock-supabase');
const iso = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);

test('Hoy es la entrada: muestra lo pendiente de los equipos en faena, y se registra desde ahí', async ({ page }) => {
  test.setTimeout(120000);
  const errores = []; page.on('pageerror', (e) => errores.push(e.message));
  const b = { tipo: 'Camion', modelo: 'Komatsu HD785-7', frecPM: 250, hrsDia: 12, fechaHorom: iso(0) };
  const T = {
    equipos: [{ ...b, sigla: 'CN-1', horomActual: 960 }, { ...b, sigla: 'CN-2', horomActual: 1010, fechaHorom: iso(40) }, { ...b, sigla: 'CN-3', horomActual: 1010 }, { ...b, sigla: 'CN-4', horomActual: 990 }],
    flota_presencia: [{ sigla: 'CN-4', hasta: iso(5), confirmado: true }],
    correctivos: [{ id: '11111111-1111-4111-8111-111111111111', sigla: 'CN-3', fecha: iso(2), fechaEntrada: iso(2), fechaSalida: null, estatusEq: 'Fuera de Servicio', estadoOT: 'Pendiente', tipo: 'Correctivo', sintoma: 'fuga <b>hidráulica</b>' },
      { id: '22222222-2222-4222-8222-222222222222', sigla: 'CN-4', fecha: iso(9), fechaEntrada: iso(9), fechaSalida: null, estatusEq: 'Fuera de Servicio', estadoOT: 'Pendiente', tipo: 'Correctivo', sintoma: 'x' }],
    registros_pm: [{ id: '33333333-3333-4333-8333-333333333333', equipo: 'CN-1', tipoPM: 'PM1', fechaEntrada: iso(20), horomReal: 740 }, { id: '44444444-4444-4444-8444-444444444444', equipo: 'CN-3', tipoPM: 'PM1', fechaEntrada: iso(30), horomReal: 745 }],
    vencimientos: [{ sigla: 'CN-1', vencTipo: 'Seguro', ultima: iso(370), proxima: iso(5), periodicidadMeses: 12 }, { sigla: 'CN-4', vencTipo: 'Seguro', ultima: iso(370), proxima: iso(5), periodicidadMeses: 12 }],
  };
  await mockSupabase(page, { loginOk: true, role: 'admin', nombre: 'Admin Test' });
  await page.route(/\/rest\/v1\/([a-z_]+)(\?.*)?$/, (route) => {
    const t = route.request().url().match(/\/rest\/v1\/([a-z_]+)/)[1];
    if (route.request().method() !== 'GET' || !T[t]) return route.fallback();
    return route.fulfill({ contentType: 'application/json', headers: { 'content-range': '0-' + (T[t].length - 1) + '/' + T[t].length }, body: JSON.stringify(T[t]) });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.waitForFunction(() => !!window._turnstileToken);
  await page.locator('#li_email').fill('admin@test.com');
  await page.locator('#li_pass').fill('claveCorrecta123');
  await page.locator('#li_btn').click();
  await expect(page.locator('#s-hoy')).toHaveClass(/\bon\b/, { timeout: 20000 });
  await expect(page.locator('#hoy-det')).toContainText('CN-3', { timeout: 30000 });
  await expect(page.locator('#hoy-det')).toContainText('fuga <b>hidráulica</b>');   // el texto se escapa
  await expect(page.locator('#hoy-pm')).toContainText('CN-1');
  await expect(page.locator('#hoy-sinreg')).toContainText('PM3 de 1.000 h');              // CN-3 pasó 1.000 y su última PM fue a 745
  await expect(page.locator('#hoy-sinreg')).not.toContainText('CN-1');
  await expect(page.locator('#hoy-hor')).toContainText('CN-2');
  await expect(page.locator('#hoy-ven')).toContainText('vencido hace 5 días');
  await expect(page.locator('#s-hoy')).not.toContainText('CN-4');                    // desmovilizado
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.locator('#hoy-hor .hoy-fila', { hasText: 'CN-2' }).getByRole('button', { name: 'Anotar' }).click();
  await expect(page.locator('#hEq')).toHaveValue('CN-2');
  await page.evaluate(() => cm());
  await page.locator('#hoy-sinreg .hoy-fila', { hasText: 'CN-3' }).getByRole('button', { name: 'Registrar' }).click();
  await expect(page.locator('#rEq')).toHaveValue('CN-3');
  await page.evaluate(() => cm());
  await page.locator('#hoy-pm .hoy-sig', { hasText: 'CN-1' }).click();
  await expect(page.locator('#fBuscarEq')).toHaveValue('CN-1');
  expect(errores).toEqual([]);
});
