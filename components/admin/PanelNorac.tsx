"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  adminBalanceNorac, adminBorrarIngresoNorac, adminCopiarIngresosNorac, adminCrearIngresoNorac, adminEditarIngresoNorac,
  type BalanceNorac as Balance, type IngresoNorac, type IngresoNoracEntrada, type MonedaGasto,
} from "@/lib/api";
import { SkeletonLista } from "@/components/Skeletons";
import { dinero, porMonedaTexto } from "@/lib/dinero";
import { mesVecino, nombreMes, PESTANAS, type Pestana } from "@/lib/norac";
import { GastosNorac } from "@/components/admin/GastosNorac";
import { ResumenLeadAI } from "@/components/admin/ResumenLeadAI";

/**
 * BALANCE DE NORAC (super admin, 2027-01-01): lo que entró, lo que falta
 * cobrar, lo que se gastó y lo que queda en el mes, con el total por producto.
 * Lo de Sania y las suscripciones de LeadAI llegan solos; el resto se anota.
 * Un solo mes manda en las cifras, los ingresos y los gastos.
 */

const PRODUCTOS: Record<string, string> = {
  stocknow: "StockNow", leadai: "LeadAI", publicidad: "Publicidad para clientes", fitcore: "FitCore", facnow: "FacNow",
  wappido: "Wappido", web: "Webs y proyectos", otros: "Otros",
};
const NOMBRES: Record<string, string> = { ...PRODUCTOS, sania: "Sania", norac: "Norac Labs" };

const ddmm = (f: string) => `${f.slice(8, 10)}/${f.slice(5, 7)}`;
const hoyLima = () => new Date(Date.now() - 5 * 3_600_000).toISOString().slice(0, 10);

const campo = "w-full rounded-xl bg-arena px-3 py-2 text-[0.9rem] text-tinta ring-1 ring-linea focus:outline-none focus:ring-2 focus:ring-brasa";
const etiqueta = "text-[0.8rem] font-semibold text-tinta-2";

function FormIngreso({ inicial, onGuardar, onCancelar }: {
  inicial: IngresoNoracEntrada; onGuardar: (i: IngresoNoracEntrada) => Promise<void>; onCancelar: () => void;
}) {
  const [i, setI] = useState(inicial);
  const [monto, setMonto] = useState(inicial.montoCentavos ? (inicial.montoCentavos / 100).toFixed(2) : "");
  const [error, setError] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);

  async function enviar(e: React.FormEvent) {
    e.preventDefault();
    const n = Number(monto.replace(",", "."));
    if (!i.cliente.trim() || !i.concepto.trim()) return setError("Falta el cliente o el concepto.");
    if (!Number.isFinite(n) || monto.trim() === "") return setError("El monto tiene que ser un número.");
    setGuardando(true);
    setError(null);
    try {
      await onGuardar({ ...i, cliente: i.cliente.trim(), concepto: i.concepto.trim(), montoCentavos: Math.round(n * 100), nota: i.nota?.trim() || null });
    } catch {
      setError("No se pudo guardar. Revisa los datos e inténtalo de nuevo.");
      setGuardando(false);
    }
  }

  return (
    <form onSubmit={enviar} className="grid gap-3 rounded-tarjeta bg-carta p-5 ring-1 ring-linea sm:grid-cols-2">
      <label className={etiqueta}>Cliente
        <input id="ingreso-cliente" className={campo} value={i.cliente} onChange={(e) => setI({ ...i, cliente: e.target.value })} />
      </label>
      <label className={etiqueta}>Concepto
        <input id="ingreso-concepto" className={campo} value={i.concepto} onChange={(e) => setI({ ...i, concepto: e.target.value })} placeholder="Mensualidad, web, campaña…" />
      </label>
      <label className={etiqueta}>Producto
        <select id="ingreso-producto" className={campo} value={i.producto} onChange={(e) => setI({ ...i, producto: e.target.value })}>
          {Object.entries(PRODUCTOS).map(([v, t]) => <option key={v} value={v}>{t}</option>)}
        </select>
      </label>
      <div className="grid grid-cols-[7rem_1fr] gap-2">
        <label className={etiqueta}>Moneda
          <select id="ingreso-moneda" className={campo} value={i.moneda} onChange={(e) => setI({ ...i, moneda: e.target.value as MonedaGasto })}>
            <option value="PEN">Soles</option>
            <option value="USD">Dólares</option>
          </select>
        </label>
        <label className={etiqueta}>Monto
          <input id="ingreso-monto" inputMode="decimal" className={`${campo} tabular-nums`} value={monto} onChange={(e) => setMonto(e.target.value)} placeholder="0.00" />
        </label>
      </div>
      <label className={etiqueta}>Estado
        <select
          id="ingreso-estado" className={campo} value={i.estado}
          onChange={(e) => setI({ ...i, estado: e.target.value as IngresoNorac["estado"], fecha: e.target.value === "cobrado" ? i.fecha ?? hoyLima() : null })}
        >
          <option value="por_cobrar">Por cobrar</option>
          <option value="cobrado">Ya pagó</option>
        </select>
      </label>
      <label className={etiqueta}>Fecha de pago
        <input id="ingreso-fecha" type="date" className={campo} disabled={i.estado !== "cobrado"} value={i.fecha ?? ""} onChange={(e) => setI({ ...i, fecha: e.target.value || null })} />
      </label>
      <label className={`${etiqueta} sm:col-span-2`}>Nota
        <input id="ingreso-nota" className={campo} value={i.nota ?? ""} onChange={(e) => setI({ ...i, nota: e.target.value })} placeholder="Opcional" />
      </label>
      <label className="flex items-center gap-2 text-[0.85rem] text-tinta sm:col-span-2">
        <input id="ingreso-fijo" type="checkbox" checked={i.fijo} onChange={(e) => setI({ ...i, fijo: e.target.checked })} />
        Se repite cada mes
      </label>
      <p className="text-[0.8rem] text-frio sm:col-span-2">
        Lo de Sania llega solo. Si una clínica te transfirió, regístralo en el super admin de Sania para no contarlo dos veces.
      </p>
      {error && <p role="alert" className="text-[0.85rem] font-semibold text-calor sm:col-span-2">{error}</p>}
      <div className="flex gap-2 sm:col-span-2">
        <button type="submit" disabled={guardando} className="rounded-xl bg-brasa px-4 py-2 text-[0.9rem] font-bold text-white disabled:opacity-60">
          {guardando ? "Guardando…" : "Guardar ingreso"}
        </button>
        <button type="button" onClick={onCancelar} className="rounded-xl px-4 py-2 text-[0.9rem] font-semibold text-tinta-2 ring-1 ring-linea">Cancelar</button>
      </div>
    </form>
  );
}

function Cifra({ titulo, soles, dolares, detalle, destacada }: {
  titulo: string; soles: number; dolares: number; detalle?: React.ReactNode; destacada?: boolean;
}) {
  const color = destacada ? (soles < 0 ? "text-calor" : "text-ok") : "text-tinta";
  return (
    <div className="rounded-tarjeta bg-carta p-4 ring-1 ring-linea sm:p-5">
      <p className="text-[0.85rem] font-semibold text-tinta-2">{titulo}</p>
      <p className={`mt-1 text-[1.2rem] font-bold sm:text-[1.6rem] tabular-nums ${color}`}>{dinero("PEN", soles)}</p>
      {dolares !== 0 && <p className={`text-[1rem] font-bold tabular-nums ${destacada && dolares < 0 ? "text-calor" : "text-tinta"}`}>{dinero("USD", dolares)}</p>}
      {detalle && <p className="mt-1 text-[0.8rem] text-frio">{detalle}</p>}
    </div>
  );
}

export function PanelNorac({ pestana }: { pestana: Pestana }) {
  const [b, setB] = useState<Balance | null>(null);
  const [cargando, setCargando] = useState(true);
  const [form, setForm] = useState<{ id?: string; inicial: IngresoNoracEntrada } | null>(null);
  const [aBorrar, setABorrar] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  const cargar = useCallback(async (mes?: string) => {
    const r = await adminBalanceNorac(mes);
    if (r) setB(r);
    else if (mes) setAviso("No se pudo cargar ese mes. Inténtalo de nuevo.");
    setCargando(false);
  }, []);
  useEffect(() => { void (async () => { await cargar(); })(); }, [cargar]);

  async function hacer(accion: () => Promise<string>, falla: string) {
    try { setAviso(await accion()); } catch { setAviso(falla); }
    if (b) await cargar(b.mes);
  }

  if (cargando) return <SkeletonLista filas={4} />;
  if (!b) return <p className="text-[0.9rem] text-frio">No se pudo cargar el balance. Recarga la página.</p>;

  const productos = Object.entries(b.porProducto).sort(([, x], [, y]) => (y.entro.PEN ?? 0) + (y.porCobrar.PEN ?? 0) - (x.entro.PEN ?? 0) - (x.porCobrar.PEN ?? 0));
  const ingresos = [...b.ingresos].sort((x, y) => x.estado.localeCompare(y.estado) * -1 || (x.fecha ?? "").localeCompare(y.fecha ?? ""));

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[1.6rem] font-bold text-tinta">Norac, {nombreMes(b.mes)}</h1>
        <div className="flex items-center gap-2">
          <button type="button" aria-label="Mes anterior" onClick={() => cargar(mesVecino(b.mes, -1))} className="rounded-xl px-3 py-2 font-bold text-tinta ring-1 ring-linea">‹</button>
          <select
            id="balance-mes" aria-label="Mes" value={b.mes} onChange={(e) => cargar(e.target.value)}
            className="rounded-xl bg-carta px-3 py-2 text-[0.9rem] font-semibold text-tinta ring-1 ring-linea"
          >
            {[...new Set([b.mes, ...b.meses])].sort().reverse().map((m) => <option key={m} value={m}>{nombreMes(m)}</option>)}
          </select>
          <button type="button" aria-label="Mes siguiente" onClick={() => cargar(mesVecino(b.mes, 1))} className="rounded-xl px-3 py-2 font-bold text-tinta ring-1 ring-linea">›</button>
        </div>
      </div>

      {aviso && (
        <p role="status" className="rounded-xl bg-arena px-4 py-2 text-[0.88rem] text-tinta ring-1 ring-linea">
          {aviso} <button type="button" className="ml-2 font-semibold text-frio underline" onClick={() => setAviso(null)}>Cerrar</button>
        </p>
      )}
      {b.sania.estado !== "al_dia" && (
        <p role="alert" className="rounded-xl bg-tibio-suave px-4 py-2 text-[0.88rem] text-tinta">
          {b.sania.estado === "foto" && b.sania.tomadaEn
            ? `Sania no respondió: sus números son los del ${new Date(b.sania.tomadaEn).toLocaleString("es-PE", { timeZone: "America/Lima", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" })}.`
            : "Sania no respondió y no hay números guardados de este mes: el total está incompleto."}
        </p>
      )}

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <Cifra titulo="Entró" soles={b.entro.PEN ?? 0} dolares={b.entro.USD ?? 0} />
        <Cifra titulo="Por cobrar" soles={b.porCobrar.PEN ?? 0} dolares={b.porCobrar.USD ?? 0} />
        <Cifra
          titulo="Gastos" soles={b.gastos.PEN ?? 0} dolares={b.gastos.USD ?? 0}
          detalle={b.gastosPorConfirmar ? `${b.gastosPorConfirmar} por confirmar` : undefined}
        />
        <Cifra
          titulo="Queda" soles={b.queda.PEN ?? 0} dolares={b.queda.USD ?? 0} destacada
          detalle={(b.porCobrar.PEN || b.porCobrar.USD) ? <>Si cobras todo: {(["PEN", "USD"] as const).filter((m) => b.quedaSiCobras[m]).map((m) => <span key={m} className="block whitespace-nowrap">{dinero(m, b.quedaSiCobras[m] ?? 0)}</span>)}</> : undefined}
        />
      </div>

      <div className="rounded-tarjeta bg-carta p-5 ring-1 ring-linea">
        <h3 className="text-[1.05rem] font-bold text-tinta">Por producto</h3>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[560px] text-left text-[0.88rem]">
            <thead>
              <tr className="text-[0.8rem] font-semibold text-frio">
                <th className="pb-2">Producto</th><th className="pb-2 text-right">Entró</th>
                <th className="pb-2 text-right">Por cobrar</th><th className="pb-2 text-right">Gastos</th>
              </tr>
            </thead>
            <tbody>
              {productos.map(([p, f]) => (
                <tr key={p} className="border-t border-linea">
                  <td className="py-2 font-semibold text-tinta">{NOMBRES[p] ?? p}</td>
                  <td className="py-2 text-right font-semibold tabular-nums text-tinta">{porMonedaTexto(f.entro)}</td>
                  <td className="py-2 text-right tabular-nums text-tinta-2">{porMonedaTexto(f.porCobrar)}</td>
                  <td className="py-2 text-right tabular-nums text-tinta-2">{porMonedaTexto(f.gastos)}</td>
                </tr>
              ))}
              <tr className="border-t-2 border-linea">
                <td className="py-2 font-bold text-tinta">Total</td>
                {[b.entro, b.porCobrar, b.gastos].map((t, n) => <td key={n} className="py-2 text-right font-bold tabular-nums text-tinta">{porMonedaTexto(t)}</td>)}
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <nav aria-label="Secciones de Norac" className="flex gap-1 border-b border-linea">
        {(Object.keys(PESTANAS) as Pestana[]).map((p) => (
          <Link
            key={p} href={`/admin/norac?ver=${p}`} replace scroll={false} aria-current={p === pestana ? "page" : undefined}
            className={`-mb-px border-b-2 px-4 py-2.5 text-[0.95rem] font-semibold ${p === pestana ? "border-brasa text-tinta" : "border-transparent text-frio hover:text-tinta"}`}
          >{PESTANAS[p]}</Link>
        ))}
      </nav>

      {pestana === "gastos" && <GastosNorac key={b.mes} mes={b.mes} onCambio={cargar} />}
      {pestana === "leadai" && <ResumenLeadAI />}

      {pestana === "ingresos" && <>
      <div className="flex flex-wrap gap-2">
        <button
          type="button" className="rounded-xl bg-brasa px-4 py-2 text-[0.9rem] font-bold text-white"
          onClick={() => setForm({ inicial: { mes: b.mes, fecha: null, cliente: "", concepto: "", producto: "stocknow", moneda: "PEN", montoCentavos: 0, estado: "por_cobrar", fijo: false, nota: null } })}
        >Agregar ingreso</button>
        <button
          type="button" className="rounded-xl px-4 py-2 text-[0.9rem] font-semibold text-tinta ring-1 ring-linea"
          onClick={() => hacer(async () => {
            const { copiados } = await adminCopiarIngresosNorac(b.mes);
            return copiados ? `Se ${copiados === 1 ? "copió 1 ingreso" : `copiaron ${copiados} ingresos`} del mes anterior como por cobrar.` : "No había ingresos que se repitan por copiar.";
          }, "No se pudieron copiar los ingresos.")}
        >Copiar los que se repiten</button>
      </div>

      {form && (
        <FormIngreso
          key={form.id ?? "nuevo"} inicial={form.inicial} onCancelar={() => setForm(null)}
          onGuardar={async (i) => {
            if (form.id) await adminEditarIngresoNorac(form.id, i); else await adminCrearIngresoNorac(i);
            setForm(null);
            setAviso("Ingreso guardado.");
            await cargar(i.mes);
          }}
        />
      )}

      <div className="rounded-tarjeta bg-carta p-5 ring-1 ring-linea">
        <h3 className="text-[1.05rem] font-bold text-tinta">Quién paga</h3>
        {ingresos.length === 0 ? (
          <p className="mt-2 text-[0.88rem] text-frio">Sin ingresos en este mes.</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[680px] text-left text-[0.88rem]">
              <thead>
                <tr className="text-[0.8rem] font-semibold text-frio">
                  <th className="pb-2">Fecha</th><th className="pb-2">Cliente</th><th className="pb-2 pl-4">Producto</th>
                  <th className="pb-2 text-right">Monto</th><th className="pb-2 pl-4">Estado</th><th className="pb-2" />
                </tr>
              </thead>
              <tbody>
                {ingresos.map((i, n) => (
                  <tr key={i.id ?? `${i.producto}-${i.cliente}-${n}`} className="border-t border-linea align-middle">
                    <td className="whitespace-nowrap py-2 pr-4 tabular-nums text-tinta-2">{i.fecha ? `${i.estado === "por_cobrar" ? "vence " : ""}${ddmm(i.fecha)}` : "—"}</td>
                    <td className="py-2">
                      <span className="font-semibold text-tinta">{i.cliente}</span><span className="text-tinta-2"> · {i.concepto}</span>
                      {i.nota && <p className="text-[0.78rem] text-frio">{i.nota}</p>}
                    </td>
                    <td className="whitespace-nowrap py-2 pl-4 pr-4 text-tinta-2">{NOMBRES[i.producto] ?? i.producto}</td>
                    <td className="py-2 text-right font-semibold tabular-nums text-tinta">{dinero(i.moneda, i.montoCentavos)}</td>
                    <td className="whitespace-nowrap py-2 pl-4">
                      <span className={i.estado === "cobrado" ? "font-semibold text-ok" : "font-semibold text-tinta"}>{i.estado === "cobrado" ? "Pagado" : "Por cobrar"}</span>
                      {i.estimado && <span className="text-frio"> (estimado)</span>}
                    </td>
                    <td className="whitespace-nowrap py-2 pl-4 text-right">
                      {i.id && (aBorrar === i.id ? (
                        <>
                          <button type="button" className="font-semibold text-calor" onClick={() => { const id = i.id!; setABorrar(null); void hacer(async () => { await adminBorrarIngresoNorac(id); return "Ingreso borrado."; }, "No se pudo borrar ese ingreso."); }}>Sí, borrar</button>
                          <button type="button" className="ml-3 font-semibold text-frio" onClick={() => setABorrar(null)}>No</button>
                        </>
                      ) : (
                        <>
                          {i.estado === "por_cobrar" && (
                            <button type="button" className="mr-3 font-semibold text-ok" onClick={() => hacer(async () => { await adminEditarIngresoNorac(i.id!, { estado: "cobrado", fecha: hoyLima() }); return `${i.cliente}: marcado como pagado hoy.`; }, "No se pudo marcar como pagado.")}>Ya pagó</button>
                          )}
                          <button
                            type="button" className="font-semibold text-brasa"
                            onClick={() => setForm({ id: i.id!, inicial: { mes: i.mes, fecha: i.fecha, cliente: i.cliente, concepto: i.concepto, producto: i.producto, moneda: i.moneda, montoCentavos: i.montoCentavos, estado: i.estado, fijo: i.fijo, nota: i.nota } })}
                          >Editar</button>
                          <button type="button" className="ml-3 font-semibold text-frio" onClick={() => setABorrar(i.id)}>Borrar</button>
                        </>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {b.sania.sinPagosAnotados.length > 0 && (
          <p className="mt-3 text-[0.82rem] text-tinta-2">
            Figuran como clientes que pagan, pero no tienen ningún pago anotado en Sania: {b.sania.sinPagosAnotados.join(", ")}.
          </p>
        )}
      </div>
      </>}
    </section>
  );
}
