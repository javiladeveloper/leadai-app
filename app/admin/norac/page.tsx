"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { PanelNorac } from "@/components/admin/PanelNorac";
import { SkeletonLista } from "@/components/Skeletons";
import { pestanaDe } from "@/lib/norac";

/**
 * NORAC (super admin): el dinero del grupo en UNA pantalla. Antes había dos
 * secciones, «Norac» y «Gastos»; se unieron el 01/01/2027 (Jonathan: «unirlos
 * en uno solo y yo tener un mayor control de lo que gasto»).
 */
function Contenido() {
  return <PanelNorac pestana={pestanaDe(useSearchParams().get("ver"))} />;
}

export default function AdminNorac() {
  return (
    <div className="mx-auto max-w-5xl px-5 py-6">
      <Suspense fallback={<SkeletonLista filas={4} />}><Contenido /></Suspense>
    </div>
  );
}
