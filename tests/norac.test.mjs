import test from "node:test";
import assert from "node:assert/strict";
import { mesVecino, nombreMes } from "../lib/norac.ts";
import { dinero, porMonedaTexto } from "../lib/dinero.ts";

test("los meses cruzan el año en las dos direcciones", () => {
  assert.equal(mesVecino("2027-01", -1), "2026-12");
  assert.equal(mesVecino("2026-12", 1), "2027-01");
  assert.equal(nombreMes("2027-01"), "enero 2027");
});

test("soles y dólares salen por separado, también en negativo", () => {
  assert.equal(porMonedaTexto({ PEN: 103800, USD: -20000 }), "S/1,038.00 · -US$200.00");
  assert.equal(porMonedaTexto({ PEN: 0 }), "—");
  assert.equal(porMonedaTexto(undefined), "—");
  assert.equal(dinero("PEN", -16300), "-S/163.00");
});
