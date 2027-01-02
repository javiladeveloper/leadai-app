// Los meses del panel Norac (balance y gastos).
// PURO: sin React, lo prueban los tests de node.

const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

export function nombreMes(mes: string): string {
  const [a, m] = mes.split("-");
  return `${MESES[Number(m) - 1] ?? mes} ${a}`;
}

export function mesVecino(mes: string, paso: number): string {
  const [a, m] = mes.split("-").map(Number);
  return new Date(Date.UTC(a, m - 1 + paso, 1)).toISOString().slice(0, 7);
}

type Totales = { PEN?: number; USD?: number };

/** Lo ya pagado y lo que falta pagar del mes, por moneda: solo lo confirmado salió de la cuenta. */
export function pagadoYFalta(gastos: { moneda: string; montoCentavos: number; estado: string }[]): { pagado: Totales; falta: Totales } {
  const r: { pagado: Totales; falta: Totales } = { pagado: {}, falta: {} };
  for (const g of gastos) {
    const t = g.estado === "confirmado" ? r.pagado : r.falta;
    const m = g.moneda === "USD" ? "USD" : "PEN";
    t[m] = (t[m] ?? 0) + g.montoCentavos;
  }
  return r;
}

export const PESTANAS = { ingresos: "Ingresos", gastos: "Gastos", leadai: "LeadAI" } as const;
export type Pestana = keyof typeof PESTANAS;
export const pestanaDe = (v: string | null): Pestana => (v === "gastos" || v === "leadai" ? v : "ingresos");
