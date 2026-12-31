import { describe, it, expect } from 'vitest';
import { C } from '../logic.js';
const E = (horomActual, frecPM = 250) => ({ horomActual, frecPM });
const R = (horomReal, tipoPM = 'PM1') => ({ horomReal, tipoPM });
describe('C.pmSinRegistrar', () => {
  it('avisa el hito pasado sin PM (CN-7578 y CN-9507)', () => {
    expect(C.pmSinRegistrar(E(6002), [R(5750)])).toEqual({ hito: 6000, tipo: 'PM4', pasada: 2, ultimo: { horom: 5750, tipo: 'PM1' }, cuantas: 1 });
    expect(C.pmSinRegistrar(E(21260.7), [R(20750), R(21029, 'PM3')]).hito).toBe(21250);
  });
  it('no avisa si el hito se cubrió antes o después de tiempo', () => {
    expect(C.pmSinRegistrar(E(17018), [R(16980, 'PM3')])).toBe(null);
    expect(C.pmSinRegistrar(E(334.6), [R(263)])).toBe(null);
    expect(C.pmSinRegistrar(E(452137, 10000), [R(452137, 'PM2')])).toBe(null);
  });
  it('un PM sin tipo cuenta; un correctivo o un horómetro imposible, no', () => {
    expect(C.pmSinRegistrar(E(16435), [R(16250, null)])).toBe(null);
    expect(C.pmSinRegistrar(E(6002), [R(5750), R(6001, 'Correctivo'), R(60000)]).hito).toBe(6000);
  });
  it('equipo nuevo bajo su primer hito, o sin horómetro: nada; pasado y sin PM: avisa', () => {
    expect(C.pmSinRegistrar(E(189.5), [])).toBe(null);
    expect(C.pmSinRegistrar(E(0), [])).toBe(null);
    expect(C.pmSinRegistrar(E(260), [])).toMatchObject({ hito: 250, ultimo: null });
  });
});
describe('proxPM y hito pendiente (2026-12-28)', () => {
  it('un PM2 no cubre un hito lejano por delante (bus BS-5752)', () => {
    [452137, 455000, 458000, 459999].forEach(h => expect(C.proxPM(h, 10000, 452137, 'PM2')).toBe(460000));
    expect(C.proxPM(1977, 250, 1977, 'PM4')).toBe(2250);
  });
  it('un PM posterior al hito marcado a mano lo cubre; uno anterior no', () => {
    const e = () => ({ horomActual: 452137, frecPM: 10000, hrsDia: 300, fechaHorom: new Date().toISOString().slice(0, 10), pmPendienteManual: 440000 });
    expect(C.recalc(e(), 300, 452137, 'PM2').horomProxPM).toBe(460000);
    expect(C.recalc(e(), 300, 430000, 'PM4').horomProxPM).toBe(440000);
  });
});
