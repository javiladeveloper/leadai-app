import { redirect } from "next/navigation";

// Los gastos viven dentro de Norac desde el 01/01/2027; la dirección vieja sigue sirviendo.
export default function GastosNorac() {
  redirect("/admin/norac?ver=gastos");
}
