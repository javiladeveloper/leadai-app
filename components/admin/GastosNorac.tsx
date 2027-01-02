"use client";

import { useCallback, useEffect, useState } from "react";
import {
  adminBorrarGastoNorac, adminCopiarFijosNorac, adminCrearGastoNorac, adminEditarGastoNorac, adminGastosNorac,
  type GastoNorac, type GastoNoracEntrada, type MonedaGasto, type PorMoneda, type ResumenGastosNorac,
} from "@/lib/api";
import { SkeletonLista } from "@/components/Skeletons";
import { dinero, porMonedaTexto } from "@/lib/dinero";
import { pagadoYFalta } from "@/lib/norac";

/**
 * GASTOS DE NORAC (2026-12-01; pestaña de Norac desde 2027-01-01).
 *
 * Lo que el grupo paga cada mes: IA, tecnología, publicidad y personas. Cada
 * gasto en SU moneda (decisión de Jonathan: lo cobrado en soles en soles, lo
 * cobrado en dólares en dólares) y los totales por moneda, sin tipo de cambio.
 * Los recibos del correo entran solos; lo variable (Emer) se carga aquí.
 */

const CATEGORIAS: Record<string, string> = {
  ia: "IA", tecnologia: "Tecnología", publicidad: "Publicidad", personas: "Personas", otros: "Otros",
};
const PRODUCTOS: Record<string, string> = { sania: "Sania", stocknow: "StockNow", leadai: "LeadAI", norac: "Norac Labs", publicidad: "Publicidad para clientes" };
const ESTADOS: Record<string, string> = { confirmado: "Pagado", estimado: "Por pagar", por_confirmar: "Por confirmar" };
const ORDEN_CATEGORIAS = Object.keys(CATEGORIAS);

function Variacion({ actual, anterior }: { actual?: number; anterior?: number }) {
  if (!anterior || actual === undefined) return null;
  const pct = Math.round(((actual - anterior) / Math.abs(anterior)) * 100);
  if (pct === 0) return <span className="text-frio">igual que el mes anterior</span>;
  // Gastar más es la mala noticia.
  return (
    <span className={pct > 0 ? "font-semibold text-calor" : "font-semibold text-ok"}>
      {pct > 0 ? "+" : ""}{pct} %
    </span>
  );
}

const VACIO = (mes: string): GastoNoracEntrada => ({
  mes, fecha: null, proveedor: "", concepto: "", categoria: "tecnologia", producto: "norac", moneda: "PEN",
  montoCentavos: 0, origen: "manual", estado: "confirmado", fijo: false, nota: null,
});

function FormGasto({
  inicial, onGuardar, onCancelar,
}: { inicial: GastoNoracEntrada; onGuardar: (g: GastoNoracEntrada) => Promise<void>; onCancelar: () => void }) {
  const [g, setG] = useState(inicial);
  const [monto, setMonto] = useState(inicial.montoCentavos ? (inicial.montoCentavos / 100).toFixed(2) : "");
  const [error, setError] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);
  const campo = "w-full rounded-xl bg-arena px-3 py-2 text-[0.9rem] text-tinta ring-1 ring-linea focus:outline-none focus:ring-2 focus:ring-brasa";

  async function enviar(e: React.FormEvent) {
    e.preventDefault();
    const n = Number(monto.replace(",", "."));
    if (!g.proveedor.trim() || !g.concepto.trim()) return setError("Falta el proveedor o el concepto.");
    if (!Number.isFinite(n) || monto.trim() === "") return setError("El monto tiene que ser un número (usa negativo para un reembolso).");
    setGuardando(true);
    setError(null);
    try {
      await onGuardar({ ...g, proveedor: g.proveedor.trim(), concepto: g.concepto.trim(), montoCentavos: Math.round(n * 100), nota: g.nota?.trim() || null });
    } catch {
      setError("No se pudo guardar. Revisa los datos e inténtalo de nuevo.");
      setGuardando(false);
    }
  }

  return (
    <form onSubmit={enviar} className="grid gap-3 rounded-tarjeta bg-carta p-5 ring-1 ring-linea sm:grid-cols-2">
      <label className="text-[0.8rem] font-semibold text-tinta-2">Proveedor
        <input id="gasto-proveedor" className={campo} value={g.proveedor} onChange={(e) => setG({ ...g, proveedor: e.target.value })} placeholder="Supabase, Emer, Meta…" />
      </label>
      <label className="text-[0.8rem] font-semibold text-tinta-2">Concepto
        <input id="gasto-concepto" className={campo} value={g.concepto} onChange={(e) => setG({ ...g, concepto: e.target.value })} placeholder="Plan Pro, apoyo de noviembre…" />
      </label>
      <label className="text-[0.8rem] font-semibold text-tinta-2">Categoría
        <select id="gasto-categoria" className={campo} value={g.categoria} onChange={(e) => setG({ ...g, categoria: e.target.value })}>
          {Object.entries(CATEGORIAS).map(([v, t]) => <option key={v} value={v}>{t}</option>)}
        </select>
      </label>
      <label className="text-[0.8rem] font-semibold text-tinta-2">Producto
        <select id="gasto-producto" className={campo} value={g.producto} onChange={(e) => setG({ ...g, producto: e.target.value })}>
          {Object.entries(PRODUCTOS).map(([v, t]) => <option key={v} value={v}>{t}</option>)}
        </select>
      </label>
      <div className="grid grid-cols-[7rem_1fr] gap-2">
        <label className="text-[0.8rem] font-semibold text-tinta-2">Moneda
          <select id="gasto-moneda" className={campo} value={g.moneda} onChange={(e) => setG({ ...g, moneda: e.target.value as MonedaGasto })}>
            <option value="PEN">Soles</option>
            <option value="USD">Dólares</option>
          </select>
        </label>
        <label className="text-[0.8rem] font-semibold text-tinta-2">Monto
          <input id="gasto-monto" inputMode="decimal" className={`${campo} tabular-nums`} value={monto} onChange={(e) => setMonto(e.target.value)} placeholder="0.00" />
        </label>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <label className="text-[0.8rem] font-semibold text-tinta-2">Mes
          <input id="gasto-mes" type="month" className={campo} value={g.mes} onChange={(e) => e.target.value && setG({ ...g, mes: e.target.value })} />
        </label>
        <label className="text-[0.8rem] font-semibold text-tinta-2">Fecha de cobro
          <input id="gasto-fecha" type="date" className={campo} value={g.fecha ?? ""} onChange={(e) => setG({ ...g, fecha: e.target.value || null })} />
        </label>
      </div>
      <label className="text-[0.8rem] font-semibold text-tinta-2">Estado
        <select id="gasto-estado" className={campo} value={g.estado} onChange={(e) => setG({ ...g, estado: e.target.value })}>
          {Object.entries(ESTADOS).map(([v, t]) => <option key={v} value={v}>{t}</option>)}
        </select>
      </label>
      <label className="flex items-center gap-2 self-end pb-2 text-[0.85rem] text-tinta">
        <input id="gasto-fijo" type="checkbox" checked={g.fijo} onChange={(e) => setG({ ...g, fijo: e.target.checked })} />
        Se repite cada mes (se copia al mes siguiente)
      </label>
      <label className="text-[0.8rem] font-semibold text-tinta-2 sm:col-span-2">Nota
        <input id="gasto-nota" className={campo} value={g.nota ?? ""} onChange={(e) => setG({ ...g, nota: e.target.value })} placeholder="Opcional" />
      </label>
      {error && <p className="text-[0.85rem] font-semibold text-calor sm:col-span-2">{error}</p>}
      <div className="flex gap-2 sm:col-span-2">
        <button type="submit" disabled={guardando} className="rounded-xl bg-brasa px-4 py-2 text-[0.9rem] font-bold text-white disabled:opacity-60">
          {guardando ? "Guardando…" : "Guardar gasto"}
        </button>
        <button type="button" onClick={onCancelar} className="rounded-xl px-4 py-2 text-[0.9rem] font-semibold text-tinta-2 ring-1 ring-linea">
          Cancelar
        </button>
      </div>
    </form>
  );
}

function TablaPorMoneda({ titulo, filas, nombres }: { titulo: string; filas: Record<string, PorMoneda>; nombres: Record<string, string> }) {
  const claves = Object.keys(filas).sort((a, b) => (filas[b].PEN ?? 0) - (filas[a].PEN ?? 0) || (filas[b].USD ?? 0) - (filas[a].USD ?? 0));
  return (
    <div className="rounded-tarjeta bg-carta p-5 ring-1 ring-linea">
      <h2 className="text-[1.05rem] font-bold text-tinta">{titulo}</h2>
      {claves.length === 0 ? (
        <p className="mt-2 text-[0.88rem] text-frio">Sin gastos este mes.</p>
      ) : (
        <table className="mt-3 w-full text-left text-[0.88rem]">
          <thead>
            <tr className="text-[0.74rem] font-bold uppercase tracking-wide text-frio">
              <th className="pb-2" />
              <th className="pb-2 text-right">Soles</th>
              <th className="pb-2 text-right">Dólares</th>
            </tr>
          </thead>
          <tbody>
            {claves.map((k) => (
              <tr key={k} className="border-t border-linea">
                <td className="py-2 font-semibold text-tinta">{nombres[k] ?? k}</td>
                <td className="py-2 text-right tabular-nums text-tinta">{filas[k].PEN ? dinero("PEN", filas[k].PEN) : "—"}</td>
                <td className="py-2 text-right tabular-nums text-tinta">{filas[k].USD ? dinero("USD", filas[k].USD) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

const hoyLima = () => new Date(Date.now() - 5 * 3_600_000).toISOString().slice(0, 10);

/** El mes lo manda la pantalla; `onCambio` recarga las cifras de arriba tras cada cambio. */
export function GastosNorac({ mes, onCambio }: { mes: string; onCambio: (mes: string) => Promise<void> }) {
  const [r, setR] = useState<ResumenGastosNorac | null>(null);
  const [cargando, setCargando] = useState(true);
  const [form, setForm] = useState<{ id?: string; inicial: GastoNoracEntrada } | null>(null);
  const [aBorrar, setABorrar] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    setR(await adminGastosNorac(mes));
    setCargando(false);
  }, [mes]);
  useEffect(() => { void (async () => { await cargar(); })(); }, [cargar]);

  async function refrescar(otroMes = mes) {
    await Promise.all([cargar(), onCambio(otroMes)]);
  }

  async function guardar(g: GastoNoracEntrada) {
    if (form?.id) await adminEditarGastoNorac(form.id, g);
    else await adminCrearGastoNorac(g);
    setForm(null);
    setAviso(form?.id ? "Gasto actualizado." : "Gasto agregado.");
    await refrescar(g.mes);
  }

  async function borrar(id: string) {
    try {
      await adminBorrarGastoNorac(id);
      setAviso("Gasto borrado.");
    } catch {
      setAviso("No se pudo borrar ese gasto.");
    }
    setABorrar(null);
    await refrescar();
  }

  async function marcarPagado(g: GastoNorac) {
    try {
      await adminEditarGastoNorac(g.id, { estado: "confirmado", fecha: hoyLima() });
      setAviso(`${g.proveedor}: marcado como pagado hoy.`);
    } catch {
      setAviso("No se pudo marcar como pagado.");
    }
    await refrescar();
  }

  async function copiarFijos() {
    try {
      const { copiados } = await adminCopiarFijosNorac(mes);
      setAviso(copiados ? `Se copiaron ${copiados} gastos fijos del mes anterior como «Por pagar».` : "No había gastos fijos nuevos que copiar.");
    } catch {
      setAviso("No se pudieron copiar los fijos.");
    }
    await refrescar();
  }

  const porCategoria: Record<string, GastoNorac[]> = {};
  for (const g of r?.gastos ?? []) (porCategoria[g.categoria] ??= []).push(g);
  const { pagado, falta } = pagadoYFalta(r?.gastos ?? []);

  return (
    <div className="space-y-4">
      {aviso && (
        <p role="status" className="rounded-xl bg-arena px-4 py-2 text-[0.88rem] text-tinta ring-1 ring-linea">
          {aviso} <button type="button" className="ml-2 font-semibold text-frio underline" onClick={() => setAviso(null)}>Cerrar</button>
        </p>
      )}

      {cargando && !r && <SkeletonLista filas={4} />}
      {!cargando && !r && <p className="text-[0.9rem] text-frio">No se pudieron cargar los gastos. Recarga la página.</p>}

      {r && r.mes === mes && (
        <>
          <dl className="grid gap-4 rounded-tarjeta bg-carta p-5 ring-1 ring-linea sm:grid-cols-3">
            <div>
              <dt className="text-[0.85rem] font-semibold text-tinta-2">Ya pagado</dt>
              <dd className="mt-1 text-[1.15rem] font-bold tabular-nums text-ok">{porMonedaTexto(pagado)}</dd>
            </div>
            <div>
              <dt className="text-[0.85rem] font-semibold text-tinta-2">Falta pagar</dt>
              <dd className="mt-1 text-[1.15rem] font-bold tabular-nums text-tinta">{porMonedaTexto(falta)}</dd>
            </div>
            <div>
              <dt className="text-[0.85rem] font-semibold text-tinta-2">Frente al mes anterior</dt>
              <dd className="mt-1 text-[0.88rem]">
                {(["PEN", "USD"] as const).filter((m) => r.mesAnterior.total[m]).map((m) => (
                  <span key={m} className="block">{m === "PEN" ? "Soles" : "Dólares"}: <Variacion actual={r.total[m] ?? 0} anterior={r.mesAnterior.total[m]} /></span>
                ))}
              </dd>
            </div>
          </dl>

          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => setForm({ inicial: VACIO(r.mes) })} className="rounded-xl bg-brasa px-4 py-2 text-[0.9rem] font-bold text-white">
              Agregar gasto
            </button>
            <button type="button" onClick={copiarFijos} className="rounded-xl px-4 py-2 text-[0.9rem] font-semibold text-tinta ring-1 ring-linea">
              Copiar fijos del mes anterior
            </button>
          </div>

          {form && (
            <FormGasto key={form.id ?? "nuevo"} inicial={form.inicial} onGuardar={guardar} onCancelar={() => setForm(null)} />
          )}

          <div className="rounded-tarjeta bg-carta p-5 ring-1 ring-linea">
            <h2 className="text-[1.05rem] font-bold text-tinta">Qué estás pagando</h2>
            {r.gastos.length === 0 ? (
              <p className="mt-2 text-[0.88rem] text-frio">
                Todavía no hay gastos este mes. Usa “Copiar fijos del mes anterior” para traer sueldos y suscripciones, o agrega uno a mano.
              </p>
            ) : (
              <div className="mt-3 overflow-x-auto">
                <table className="w-full min-w-[720px] text-left text-[0.88rem]">
                  <thead>
                    <tr className="text-[0.8rem] font-semibold text-frio">
                      <th className="pb-2 pr-3">Fecha</th>
                      <th className="pb-2">Proveedor y concepto</th>
                      <th className="pb-2">Producto</th>
                      <th className="pb-2 text-right">Monto</th>
                      <th className="pb-2 pl-4">Estado</th>
                      <th className="pb-2" />
                    </tr>
                  </thead>
                  {ORDEN_CATEGORIAS.filter((c) => porCategoria[c]).map((c) => (
                    <tbody key={c}>
                      <tr>
                        <td colSpan={6} className="pb-1 pt-4 text-[0.78rem] font-bold uppercase tracking-wide text-tinta-2">
                          {CATEGORIAS[c]} · {porMonedaTexto(r.porCategoria[c])}
                        </td>
                      </tr>
                      {porCategoria[c].map((g) => (
                        <tr key={g.id} className="border-t border-linea align-middle">
                          <td className="py-2 tabular-nums text-tinta-2">{g.fecha ? g.fecha.slice(8, 10) + "/" + g.fecha.slice(5, 7) : "—"}</td>
                          <td className="py-2">
                            <span className="font-semibold text-tinta">{g.proveedor}</span>
                            <span className="text-tinta-2"> · {g.concepto}</span>
                            {g.fijo && <span className="ml-1.5 rounded-full bg-arena px-2 py-0.5 text-[0.7rem] font-bold text-frio ring-1 ring-linea">Fijo</span>}
                            {g.nota && <p className="text-[0.78rem] text-frio">{g.nota}</p>}
                          </td>
                          <td className="py-2 text-tinta-2">{PRODUCTOS[g.producto] ?? g.producto}</td>
                          <td className={`py-2 text-right font-semibold tabular-nums ${g.montoCentavos < 0 ? "text-ok" : "text-tinta"}`}>{dinero(g.moneda, g.montoCentavos)}</td>
                          <td className="whitespace-nowrap py-2 pl-4">
                            <span className={`rounded-full px-2 py-0.5 text-[0.72rem] font-bold ${
                              g.estado === "por_confirmar" ? "bg-tibio-suave text-tinta" : g.estado === "estimado" ? "bg-arena text-tinta-2 ring-1 ring-linea" : "text-ok"
                            }`}>{ESTADOS[g.estado] ?? g.estado}</span>
                          </td>
                          <td className="whitespace-nowrap py-2 text-right">
                            {aBorrar === g.id ? (
                              <>
                                <button type="button" onClick={() => borrar(g.id)} className="font-semibold text-calor">Sí, borrar</button>
                                <button type="button" onClick={() => setABorrar(null)} className="ml-3 font-semibold text-frio">No</button>
                              </>
                            ) : (
                              <>
                                {g.estado !== "confirmado" && (
                                  <button type="button" onClick={() => marcarPagado(g)} className="mr-3 font-semibold text-ok">Ya pagué</button>
                                )}
                                <button type="button" onClick={() => setForm({ id: g.id, inicial: { mes: g.mes, fecha: g.fecha, proveedor: g.proveedor, concepto: g.concepto, categoria: g.categoria, producto: g.producto, moneda: g.moneda, montoCentavos: g.montoCentavos, origen: g.origen, estado: g.estado, fijo: g.fijo, nota: g.nota } })} className="font-semibold text-brasa">Editar</button>
                                <button type="button" onClick={() => setABorrar(g.id)} className="ml-3 font-semibold text-frio">Borrar</button>
                              </>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  ))}
                </table>
              </div>
            )}
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <TablaPorMoneda titulo="Por categoría" filas={r.porCategoria} nombres={CATEGORIAS} />
            <TablaPorMoneda titulo="Anuncios" filas={r.publicidad ?? {}} nombres={PRODUCTOS} />
          </div>
        </>
      )}
    </div>
  );
}
