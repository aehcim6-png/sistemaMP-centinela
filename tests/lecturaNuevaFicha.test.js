import { describe, it, expect } from 'vitest';
import { lecturaNuevaParaFicha } from '../logic.js';
const e = { sigla: 'GE-1', horomActual: 9901, fechaHorom: '2026-11-19', hrsDia: 24 };
const L = (fecha, horomFin) => ({ sigla: 'GE-1', fecha, horomFin });
const HOY = '2026-12-23';
describe('lecturaNuevaParaFicha', () => {
  it('toma la más nueva y, en el mismo día, la mayor', () => {
    expect(lecturaNuevaParaFicha(e, [L('2026-12-20', 10640), L('2026-12-22', 10670), L('2026-12-22', 10675)], HOY)).toEqual({ valor: 10675, fecha: '2026-12-22' });
  });
  it('ignora la misma fecha, las anteriores, las futuras, las que bajan y los saltos imposibles', () => {
    expect(lecturaNuevaParaFicha(e, [L('2026-11-19', 9950), L('2026-11-01', 9990), L('2026-12-30', 10700), L('2026-12-20', 9000), L('2026-11-21', 17833), L('2026-12-01', 0)], HOY)).toBe(null);
  });
  it('una lectura mala no tapa la buena anterior', () => {
    expect(lecturaNuevaParaFicha(e, [L('2026-12-20', 10640), L('2026-12-22', 106750)], HOY)).toEqual({ valor: 10640, fecha: '2026-12-20' });
  });
  it('en km usa el uso nominal del equipo', () => {
    const c = { horomActual: 100000, fechaHorom: '2026-12-20', hrsDia: 200, unidad: 'km' };
    expect(lecturaNuevaParaFicha(c, [L('2026-12-22', 100900)], HOY)).toEqual({ valor: 100900, fecha: '2026-12-22' });
    expect(lecturaNuevaParaFicha(c, [L('2026-12-22', 109000)], HOY)).toBe(null);
  });
  it('sin ficha válida no inventa', () => { expect(lecturaNuevaParaFicha({ horomActual: 0, fechaHorom: '2026-12-01' }, [L('2026-12-22', 5)], HOY)).toBe(null); });
});
