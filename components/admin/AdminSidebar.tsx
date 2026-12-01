"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { IconoReportes, IconoBandeja, IconoRayo } from "@/components/Iconos";
import { LogoLeadAI } from "@/components/LogoLeadAI";

/**
 * Las secciones del panel de plataforma. EXPORTADA (2026-09-09) porque la
 * barra de móvil (`AdminNavInferior`) usa esta misma lista: tener dos listas
 * es cómo el panel de negocio se desincronizó antes — agregar una sección
 * obligaba a acordarse de dos archivos.
 *
 * `corto` para la barra angosta, donde "Aprendizaje" no entra.
 */
export const SECCIONES_ADMIN = [
  { href: "/admin", label: "Métricas", Icono: IconoReportes },
  { href: "/admin/negocios", label: "Negocios", Icono: IconoBandeja },
  { href: "/admin/aprendizaje", label: "Aprendizaje", corto: "Datos", Icono: IconoRayo },
  // Operación de placas NFC (2026-08-29): alta de lotes con PINs, inventario,
  // reset de PIN y liberar para reventa.
  { href: "/admin/placas", label: "Placas", Icono: IconoBandeja },
  // Torre de control Norac (2026-08-29): MRR real, cuentas, placas por marca
  // y conexiones del ecosistema — la vista de dueño de grupo.
  { href: "/admin/norac", label: "Norac", Icono: IconoReportes },
  // Gastos de Norac (2026-12-01): lo que pagamos cada mes, cada moneda por su lado.
  { href: "/admin/norac/gastos", label: "Gastos", Icono: IconoReportes },
];

/**
 * La sección activa es la de prefijo MÁS LARGO (2026-12-01): con "Gastos" en
 * /admin/norac/gastos, el prefijo /admin/norac encendía también "Norac".
 * /admin es exacto. La usan el sidebar y la barra de móvil.
 */
export function seccionActiva(path: string): string | null {
  if (path === "/admin") return "/admin";
  const candidatas = SECCIONES_ADMIN.map((s) => s.href)
    .filter((h) => h !== "/admin" && (path === h || path.startsWith(`${h}/`)));
  return candidatas.sort((a, b) => b.length - a.length)[0] ?? null;
}

// Sidebar del panel de super admin. Marca distinta (badge "ADMIN") para dejar
// claro que es el panel de plataforma, no el de un negocio.
export function AdminSidebar() {
  const path = usePathname();
  return (
    <aside className="hidden lg:flex lg:w-60 lg:shrink-0 lg:flex-col bg-superficie-honda text-arena">
      <div className="flex items-center gap-2 px-5 py-5">
        <LogoLeadAI className="h-9 w-9" />
        <span className="text-lg font-bold">
          Lead<span className="text-brasa">AI</span>
        </span>
        <span className="ml-1 rounded-chip bg-brasa/20 px-2 py-0.5 text-[0.65rem] font-bold uppercase tracking-wide text-brasa">
          Admin
        </span>
      </div>
      <nav className="flex-1 space-y-1 px-3">
        {SECCIONES_ADMIN.map(({ href, label, Icono }) => {
          const activo = seccionActiva(path) === href;
          return (
            <Link
              key={href}
              href={href}
              className={`flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold transition-colors ${
                activo ? "bg-brasa text-sobre-brasa" : "text-arena/80 hover:bg-white/5 hover:text-arena"
              }`}
              aria-current={activo ? "page" : undefined}
            >
              <Icono className="h-5 w-5" />
              {label}
            </Link>
          );
        })}
      </nav>
      <div className="border-t border-white/10 px-5 py-4">
        <Link href="/inicio" className="text-xs font-semibold text-arena/60 hover:text-arena">
          ← Ir a mi panel de negocio
        </Link>
      </div>
    </aside>
  );
}
