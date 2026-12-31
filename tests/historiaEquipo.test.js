// Historia de un equipo en una sola lista (2026-12-29).
import { describe, it, expect } from 'vitest';
import { historiaEquipo } from '../logic.js';
describe('historiaEquipo', () => {
  const d = {
    reg: [{ equipo: 'CN-1', tipoPM: 'PM1', fechaEntrada: '2026-07-27', horomReal: 20247, duracion: '2h 50min' }, { equipo: 'CN-2', tipoPM: 'PM2', fechaEntrada: '2026-07-28' }],
    ot: [{ sigla: 'CN-1', tipo: 'Correctivo', fecha: '2026-08-17', sistema: 'Motor', sintoma: 'Fuga de aceite', solucion: 'Cambio de sello' }, { sigla: 'CN-1', tipo: 'Inspección y Diagnóstico', fecha: '2026-08-18', sintoma: 'Chequeo' }],
    otHist: [{ sigla: 'CN-1', fecha: '2026-08-17', tipoInt: 'Correctiva', claseOT: 'correctiva', sistema: 'Motor', descripcion: 'Falla de motor' }, { sigla: 'CN-1', fecha: '2026-08-17', tipoInt: 'Correctiva', claseOT: 'correctiva', sistema: 'Motor', descripcion: 'falla  de motor' }, { sigla: 'CN-1', fecha: null, descripcion: 'sin fecha' }],
    compHist: [{ sigla: 'CN-1', comp: 'Turbo', fechaInst: '2025-02-04', horomInstalacion: 14385 }],
    neuHist: [{ sigla: 'CN-1', posicion: '2', fecha: '2025-07-17' }],
    aceite: [{ sigla: 'CN-1', fecha: '2026-10-25', componente: 'TRANSMISION', estado: 'ALERTA' }, { sigla: 'CN-1', fecha: '2026-10-26', componente: 'MOTOR', estado: 'NORMAL' }],
  };
  const h = historiaEquipo('CN-1', d);
  it('junta todas las fuentes del equipo, de lo más nuevo a lo más antiguo', () => {
    expect(h.filas.map(x => x.clase + ' ' + x.fecha)).toEqual(['aceite 2026-10-25', 'trabajo 2026-08-18', 'falla 2026-08-17', 'falla 2026-08-17', 'pm 2026-07-27', 'cambio 2025-07-17', 'cambio 2025-02-04']);
  });
  it('una nota repetida el mismo día sale una vez y lo que no tiene fecha se cuenta, no se inventa', () => {
    expect(h.filas.filter(x => /falla\s+de motor/i.test(x.texto)).length).toBe(1);
    expect(h.sinFecha).toBe(1);
  });
  it('muestra síntoma y solución, y aguanta datos vacíos', () => {
    expect(h.filas.some(x => x.texto === 'Fuga de aceite → Cambio de sello')).toBe(true);
    expect(historiaEquipo('X', {}).filas).toEqual([]);
  });
});
