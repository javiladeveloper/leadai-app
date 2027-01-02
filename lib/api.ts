// Cliente HTTP al backend de LeadAI (repo `leadia`).
// Autenticación: token de usuario (Bearer) + header X-Tenant-Id para elegir la
// empresa activa. El token y la empresa se guardan en el navegador (ver auth.ts).

import { leerSesion, leerEmpresaActiva, guardarSesion, guardarEmpresaActiva, EMPRESA_GLOBAL, type EmpresaResumen, empresasSinRestaurantes, leerEmpresaPredeterminada, guardarEmpresaPredeterminada } from "./auth";
import { cuerpoParaFetch } from "./cuerpo";
import { invalidar, pedir } from "./cache-datos";
import { normalizarEtapas, ETAPAS_DEFAULT, type EtapaEmbudo } from "./etapas";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3000";

export class ApiError extends Error {
  status: number;
  data?: unknown;
  // Sin "parameter property" (`public status`): los tests corren este archivo
  // con `--experimental-strip-types`, que no la soporta (2026-09-22).
  constructor(status: number, message: string, data?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.data = data;
  }
}

interface Opciones {
  method?: string;
  body?: unknown;
  // por defecto se manda X-Tenant-Id de la empresa activa; se puede desactivar
  // para endpoints que no dependen de empresa (auth).
  conEmpresa?: boolean;
  // por defecto se manda el token de usuario; se puede desactivar (login).
  conAuth?: boolean;
  // fuerza un X-Tenant-Id distinto de la empresa activa (bandeja global: crear
  // un lead manual en el negocio elegido sin cambiar la empresa activa).
  tenant?: string;
  // manda/acepta cookies del backend (solo la activación de placas lo usa).
  conCookies?: boolean;
}

/**
 * LA CLAVE DE CACHÉ LLEVA EL NEGOCIO (2026-10-09): el mismo `/mi-plan` de dos
 * negocios son dos datos distintos, y servir el de uno en el otro es peor que
 * no tener caché.
 */
export function claveNegocio(base: string, tenant?: string | null): string {
  const t = tenant || (typeof window !== "undefined" ? leerEmpresaActiva() : null) || "-";
  return `${base}@${t}`;
}

// Llamada genérica al backend. Arma headers de auth y empresa, parsea el error
// del backend y lo levanta como ApiError con el status real.
export async function api<T>(ruta: string, opts: Opciones = {}): Promise<T> {
  const { method = "GET", body, conEmpresa = true, conAuth = true, tenant, conCookies = false } = opts;
  const headers: Record<string, string> = { "Content-Type": "application/json" };

  if (conAuth) {
    const sesion = leerSesion();
    if (sesion?.token) headers.Authorization = `Bearer ${sesion.token}`;
  }
  if (tenant) {
    headers["X-Tenant-Id"] = tenant;
  } else if (conEmpresa) {
    const empresa = leerEmpresaActiva();
    // El centinela del modo global JAMÁS viaja como tenant: las pantallas en
    // modo global pasan `tenant` explícito o usan endpoints de plataforma.
    if (empresa && empresa !== EMPRESA_GLOBAL) headers["X-Tenant-Id"] = empresa;
  }

  let res: Response;
  try {
    res = await fetch(`${API_URL}${ruta}`, {
      method,
      headers,
      // Un string ya es JSON: se acepta las dos formas (ver lib/cuerpo.ts).
      body: cuerpoParaFetch(body),
      // Solo la activación de placas lo usa: acepta la cookie de dueño que
      // planta el backend (reconoce este navegador al tocar su propia placa).
      credentials: conCookies ? "include" : "same-origin",
    });
  } catch {
    throw new ApiError(0, "No pudimos conectar con el servidor. Revisa tu conexión.");
  }

  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(res.status, data.error ?? `Error ${res.status}`, data);
  }
  // 204 sin cuerpo
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

// Refresca la sesión guardada contra el backend (GET /auth/yo): empresas al
// día y, sobre todo, esSuperAdmin — la marca nace en el LOGIN, así que una
// sesión guardada antes de que el usuario fuera super admin (o antes de que
// existiera la marca) escondía el botón "Plataforma" para siempre. Devuelve
// si algo cambió, para que el layout re-renderice los menús.
export async function refrescarSesion(): Promise<boolean> {
  const sesion = leerSesion();
  if (!sesion) return false;
  const r = await api<{ empresas: EmpresaResumen[]; esSuperAdmin: boolean; tenantPredeterminado?: string | null }>(
    "/auth/yo",
    { conEmpresa: false },
  );
  await sincronizarPredeterminada(r.tenantPredeterminado);
  // Se compara contra la lista YA sin restaurantes: la guardada nunca los
  // tiene, y comparar con la cruda marcaría "cambio" en cada carga.
  const empresas = empresasSinRestaurantes(r.empresas);
  const cambio =
    r.esSuperAdmin !== (sesion.esSuperAdmin === true) ||
    JSON.stringify(empresas) !== JSON.stringify(sesion.empresas);
  if (cambio) {
    guardarSesion({ ...sesion, empresas, esSuperAdmin: r.esSuperAdmin });
  }
  return cambio;
}

/**
 * EL NEGOCIO PREDETERMINADO VIVE EN EL BACKEND (2026-10-01, Jonathan: "la web
 * tiene un campo de negocio por defecto, deberíamos compartir ese campo").
 * Antes era solo de este navegador; ahora lo comparten el panel y la app
 * (`Usuario.tenantPredeterminado`). El localStorage queda como caché para que
 * cada sección lo lea al instante.
 *
 * Una sola vez por navegador: si el backend todavía no tiene uno y este
 * navegador sí (lo que el dueño ya había elegido antes de este cambio), se sube.
 * Después manda el backend: un "quitar" hecho en la app también se respeta acá.
 */
const CLAVE_PREDETERMINADA_SUBIDA = "leadai.empresa.predeterminada.subida";
async function sincronizarPredeterminada(remota: string | null | undefined): Promise<void> {
  if (remota === undefined || typeof window === "undefined") return;
  const local = leerEmpresaPredeterminada();
  const yaSubida = localStorage.getItem(CLAVE_PREDETERMINADA_SUBIDA) === "1";
  if (!remota && local && !yaSubida) {
    await fijarNegocioPredeterminado(local).catch(() => undefined);
  } else if (remota !== local) {
    guardarEmpresaPredeterminada(remota);
  }
  localStorage.setItem(CLAVE_PREDETERMINADA_SUBIDA, "1");
}

/** Lo que Facebook muestra de un link (Open Graph): imagen, título, descripción y sitio. */
export interface VistaLink { url: string; titulo: string | null; descripcion: string | null; imagen: string | null; sitio: string }

/** La tarjeta que armará Facebook con el link, para verla ANTES de publicar. `null` = no hay tarjeta. */
export async function vistaDeLink(url: string, tenant?: string): Promise<VistaLink | null> {
  try {
    const r = await api<{ vista: VistaLink | null }>(`/publicaciones/vista-link?url=${encodeURIComponent(url)}`, { tenant });
    return r.vista;
  } catch {
    return null;
  }
}

/** Fija (o quita, con null) el negocio predeterminado en el backend: lo ven el panel y la app. */
export async function fijarNegocioPredeterminado(tenantId: string | null): Promise<void> {
  await api("/auth/negocio-predeterminado", { method: "PUT", body: { tenantId }, conEmpresa: false });
}

// Conecta WhatsApp por Embedded Signup: manda el code (+ ids) del popup de Meta
// al backend, que hace el intercambio y registra el canal.
export async function conectarWhatsAppEmbedded(args: {
  code: string;
  wabaId?: string;
  phoneNumberId?: string;
  redirectUri?: string;
  // 'whatsapp_business_app_onboarding' = coexistencia (el número sigue viviendo
  // en la app del celular): el backend NO lo registra vía /register.
  featureType?: string;
}): Promise<{ ok: boolean; error?: string }> {
  const token = leerSesion()?.token;
  const tenant = leerEmpresaActiva();
  try {
    const res = await fetch(`${API_URL}/canales/whatsapp/embedded-signup`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(tenant ? { 'X-Tenant-Id': tenant } : {}),
      },
      // redirectUri: el que usó el diálogo del SDK (capturado en ConectarWhatsApp);
      // Meta exige el MISMO redirect_uri al canjear el code.
      body: JSON.stringify(args),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      return { ok: false, error: data.error ?? `Error ${res.status}` };
    }
    // Recién conectado: "¿tiene canal?" tiene que dejar de ofrecer conectar.
    invalidar("canales@");
    return { ok: true };
  } catch {
    return { ok: false, error: 'No se pudo conectar con el servidor' };
  }
}

// ── La red de seguridad del Embedded Signup (2026-09-05) ──
// El caso real: en el celular, el salto a WhatsApp mata la pestaña y el code
// de Meta muere con ella. Estos dos helpers son la mitad panel del arreglo.

// Reporta los ids que Meta manda por postMessage DURANTE el flujo — antes del
// salto. Fire-and-forget: si falla, el flujo normal sigue idéntico.
export async function reportarAvanceConexion(datos: { wabaId?: string; phoneNumberId?: string }): Promise<void> {
  const token = leerSesion()?.token;
  const tenant = leerEmpresaActiva();
  try {
    await fetch(`${API_URL}/canales/whatsapp/avance`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(tenant ? { 'X-Tenant-Id': tenant } : {}),
      },
      body: JSON.stringify(datos),
      keepalive: true, // que sobreviva aunque la pestaña esté por morir
    });
  } catch { /* nunca rompe el flujo */ }
}

// La URL del flujo por REDIRECCIÓN (2026-09-05): en el celular el popup de
// FB.login no es confiable — el diálogo se abre como pestaña suelta ("Cierra
// esta pestaña") o Android mata la página que espera el code. Con esta URL la
// MISMA pestaña navega al asistente y el code vuelve a nuestro servidor.
/**
 * POR QUÉ FALLÓ, NO SOLO QUE FALLÓ (2026-09-08).
 *
 * Tres negocios trabados en esta pantalla y CERO intentos registrados en el
 * servidor: la llamada no llegaba. Pero el `catch` devolvía `null` a secas,
 * así que el panel mostraba "cargando" sin poder decir la causa — y nosotros
 * investigábamos a ciegas, descartando red, CORS y navegador uno por uno.
 *
 * Ahora el motivo viaja con el resultado. No es telemetría: es lo que el
 * dueño lee en pantalla y nos manda en una captura.
 */
export type FalloConexion =
  | { ok: true; url: string }
  | { ok: false; motivo: 'sin_sesion' | 'sin_negocio' | 'red' | 'rechazado'; detalle?: string };

export async function urlConexionWhatsAppRedirect(
  modo: "nuevo" | "coexistencia",
): Promise<FalloConexion> {
  const token = leerSesion()?.token;
  const tenant = leerEmpresaActiva();
  // Sin token o sin negocio activo la petición sale mal formada y el servidor
  // la rechaza con 401/403 — pero el dueño solo veía "cargando". Pasa cuando
  // la sesión venció con la pestaña abierta, que es MUY común en un celular
  // que estuvo horas en segundo plano.
  if (!token) return { ok: false, motivo: 'sin_sesion' };
  if (!tenant) return { ok: false, motivo: 'sin_negocio' };
  try {
    const res = await fetch(`${API_URL}/canales/whatsapp/oauth-redirect?modo=${modo}`, {
      headers: { Authorization: `Bearer ${token}`, 'X-Tenant-Id': tenant },
    });
    if (!res.ok) {
      return { ok: false, motivo: 'rechazado', detalle: `${res.status}` };
    }
    const d = (await res.json()) as { url?: string };
    if (!d.url) return { ok: false, motivo: 'rechazado', detalle: 'sin url' };
    return { ok: true, url: d.url };
  } catch (e) {
    return { ok: false, motivo: 'red', detalle: (e as Error)?.message?.slice(0, 60) };
  }
}

// ¿Meta confirmó un registro cuyo code nunca llegó? 'meta_confirmo' = mostrar
// "toca Conectar para terminar" en vez de silencio.
export async function estadoIntentoConexion(): Promise<'ninguno' | 'pendiente' | 'meta_confirmo'> {
  const token = leerSesion()?.token;
  const tenant = leerEmpresaActiva();
  try {
    const res = await fetch(`${API_URL}/canales/whatsapp/intento`, {
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(tenant ? { 'X-Tenant-Id': tenant } : {}),
      },
    });
    if (!res.ok) return 'ninguno';
    const d = (await res.json()) as { estado?: string };
    return d.estado === 'meta_confirmo' ? 'meta_confirmo' : d.estado === 'pendiente' ? 'pendiente' : 'ninguno';
  } catch {
    return 'ninguno';
  }
}

// Playbook del negocio (perfil que la IA usa). Lectura y guardado reales.
export interface PerfilNegocio {
  rubro: string;
  nombreNegocio: string;
  idioma: string;
  tono: string;
  propuestaValor: string;
  catalogo: { nombre: string; descripcion?: string; precio?: string }[];
  preguntasClave: string[];
  senalesCaliente: string[];
  senalesFrio: string[];
  objeciones: { objecion: string; respuesta: string }[];
  politicas: string;
  llamadaAccion: string;
  mensajeBienvenida?: string;
  respuestasFijas?: { palabra: string; respuesta: string }[];
}

/**
 * LO TÍPICO DE SU RUBRO (2026-08-27, Jonathan: "tantas opciones de texto
 * libre, una persona no puede saber qué escribir").
 *
 * Los negocios nuevos ya nacen con el playbook lleno; esto es para que el
 * panel ofrezca las mismas sugerencias como chips a los que ya existen.
 */
export interface SugerenciasPlaybook {
  preguntasClave: string[];
  senalesCaliente: string[];
  senalesFrio: string[];
  objeciones: { objecion: string; respuesta: string }[];
}

export async function obtenerSugerenciasPlaybook(
  // Con `rubro` se pide la plantilla de OTRO rubro, no la del perfil guardado
  // (2026-08-30): al cambiar el selector hay que comparar contra la del rubro
  // VIEJO para saber si el dueño editó sus listas o siguen siendo la plantilla.
  rubro?: string,
): Promise<SugerenciasPlaybook | null> {
  try {
    const q = rubro ? `?rubro=${encodeURIComponent(rubro)}` : "";
    const r = await api<{ sugerencias: SugerenciasPlaybook }>(`/perfil/sugerencias${q}`);
    return r.sugerencias;
  } catch {
    // Sin sugerencias la pantalla funciona igual: son ayuda, no requisito.
    return null;
  }
}

export async function obtenerPerfil(tenant?: string): Promise<PerfilNegocio | null> {
  try {
    const r = await api<{ perfil: PerfilNegocio } | PerfilNegocio>("/perfil", { tenant });
    // el backend devuelve { rubro, perfil, version } o similar — normalizamos
    return (r as { perfil?: PerfilNegocio }).perfil ?? (r as PerfilNegocio) ?? null;
  } catch (e) {
    // 404: todavía no hay perfil guardado para esta empresa — no es un error fatal.
    if (e instanceof ApiError && e.status === 404) return null;
    // Cualquier otro error (backend caído, red, 5xx) es real: lo relanzamos.
    // Devolver null acá haría que el formulario se muestre vacío y, si el
    // usuario guarda, el PUT (full-replace) pisaría el perfil real con vacío.
    throw e;
  }
}

export async function guardarPerfil(
  rubro: string,
  perfil: PerfilNegocio,
): Promise<{ ok: boolean; error?: string }> {
  try {
    await api("/perfil", { method: "PUT", body: { rubro, perfil } });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "No se pudo guardar" };
  }
}

export type NivelInteres = "frio" | "tibio" | "caliente";
// Las etapas del embudo viven en lib/etapas.ts (puro, con tests) desde
// 2026-10-09; se re-exportan acá para no mover cada import de la web.
export { ETAPAS_DEFAULT, etapaVisibleDe, normalizarEtapas, type EtapaEmbudo } from "./etapas";
// Etapas del negocio (del propio o de otro tenant del usuario, para la bandeja
// global). Nunca lanza: sin permiso o error responde las default.
export async function obtenerEtapas(tenant?: string): Promise<EtapaEmbudo[]> {
  try {
    // Sale del MISMO /mi-plan que el candado de cada sección: Conversaciones
    // lo pedía dos veces por carga (etapas de la bandeja y de la ficha).
    const r = (await miPlanCacheado(tenant)) as MiPlan & { etapasEmbudo?: EtapaEmbudo[] };
    // Con los nombres de la web ("Para atender", no "Escalados"): ver lib/etapas.ts.
    return r?.etapasEmbudo?.length ? normalizarEtapas(r.etapasEmbudo) : ETAPAS_DEFAULT;
  } catch {
    return ETAPAS_DEFAULT;
  }
}
export async function guardarEtapas(etapas: EtapaEmbudo[]): Promise<{ ok: boolean; error?: string }> {
  try {
    await api("/mi-plan", { method: "PATCH", body: { etapasEmbudo: etapas } });
    invalidar("mi-plan@");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "No se pudo guardar" };
  }
}

export type EstadoLead = "nuevo" | "nutriendo" | "escalado" | "ganado" | "perdido";

export interface Lead {
  id: string;
  nombre: string | null;
  contactoExterno: string;
  /** Cuántos pedidos se le ENTREGARON (2026-09-09): la señal de cliente fiel. */
  pedidosEntregados?: number;
  canalOrigen: string;
  nivelInteres: NivelInteres;
  estado: EstadoLead;
  resumenIA: string | null;
  borradorIA: string | null;
  nota: string | null;
  origenEtiqueta: string | null; // de dónde vino (ej. "comentario")
  /**
   * EL ORIGEN YA RESUELTO (2026-09-17). `origenEtiqueta` guarda el ad_id crudo
   * de Meta ("ad:120255972775720311"), que no le dice nada a nadie. El backend
   * lo cruza contra el historico de anuncios y devuelve esto: el nombre del
   * anuncio y lo que costo este lead.
   */
  origen?: {
    etiqueta: string;
    tipo: "anuncio" | "link" | "manual" | "otro";
    /** En qué plataforma se pagó (2026-10-06). Ausente = no vino de publicidad. */
    plataforma?: "meta" | "google" | "tiktok";
    campania?: string;
    gastoCentavos?: number;
    costoCentavos?: number;
    leadsDelAnuncio?: number;
    adId?: string;
  } | null;
  /** La venta REAL: cuándo pagó y cuánto (2026-10-07). */
  ventaEn?: string | null;
  ventaCentavos?: number | null;
  // Chatbot ON/OFF por conversación: true = el humano tomó este chat y la IA calla acá.
  botPausado?: boolean;
  // Etapa personalizada del embudo (id en las etapas del negocio) y asignación.
  etapaEmbudo?: string | null;
  asignadoA?: string | null;
  // Etiquetas libres del contacto (chips de la ficha).
  etiquetas?: string[];
  creadoEn: string;
  /**
   * Fecha del ÚLTIMO MENSAJE (la mantiene un trigger en la base). Es el orden
   * de la bandeja: la hora que se muestra tiene que ser esta, no la de la
   * última escritura (2026-10-05, "se desacomoda por última actualización").
   */
  ultimoMensajeEn?: string | null;
  actualizadoEn: string;
  /**
   * Lead de PRUEBA (simuladores del panel, demos): no cuenta en reportes ni
   * se factura. El backend lo manda con la fila completa.
   */
  esPrueba?: boolean;

  // ── CRM FASE 2 (2026-10-13): lo que la lista trae para pintar la fila sin
  // abrir el chat. Todo opcional: un backend anterior no lo manda y la fila
  // simplemente no muestra esa línea. ──
  /** Cuándo escribió el cliente por última vez. */
  ultimoEntranteEn?: string | null;
  /** El último mensaje (hasta 120 letras) y de quién fue. */
  ultimoMensaje?: string | null;
  ultimoDireccion?: "entrante" | "saliente" | null;
  /** La próxima reunión confirmada y el próximo paso pendiente (ISO). */
  proximaCitaEn?: string | null;
  proximaTareaEn?: string | null;
  /** Datos de contacto que se editan en la ficha. */
  correo?: string | null;
  empresa?: string | null;
  ciudad?: string | null;
  profesionales?: number | null;

  // ── CRM FASE 3: lo que la IA entendió del cliente ──
  /** Etiquetas que puso la IA (se muestran con 🤖; se fijan o se descartan). */
  etiquetasIA?: string[];
  datosIA?: Record<string, unknown> | null;
}

/**
 * Reinicia la conversación de un lead (2026-08-20): borra los mensajes,
 * cancela los pedidos vivos y lo deja como si escribiera por primera vez.
 * Para PROBAR el bot con el propio número. Backend: POST /leads/:id/reiniciar.
 *
 * Viaja SIEMPRE con `confirmar: true` (2026-10-13): la web solo lo llama
 * después de que la persona confirmó en pantalla, y el backend puede pasar a
 * exigirlo para leads reales (borrar el historial de un cliente no se deshace).
 */
export async function reiniciarLead(
  id: string,
  tenant?: string,
): Promise<{ ok: boolean; error?: string }> {
  try {
    await api(`/leads/${id}/reiniciar`, { method: "POST", tenant, body: { confirmar: true } });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "No se pudo reiniciar" };
  }
}

/** Los datos de contacto que se editan en la ficha (CRM fase 2). `null` o "" borra. */
export interface DatosContactoLead {
  correo?: string | null;
  empresa?: string | null;
  ciudad?: string | null;
  profesionales?: number | null;
}

// Edita datos manuales del lead: nombre, nota fijada, etiquetas y datos de
// contacto. Backend: PATCH /leads/:id (400 con el motivo en español).
export async function actualizarLead(
  id: string,
  cambios: { nombre?: string | null; nota?: string | null; etiquetas?: string[] } & DatosContactoLead,
  // El negocio del lead (2026-10-09): con varios negocios, la ficha edita un
  // lead que no es de la empresa activa, y sin esto el PATCH daba 404.
  tenant?: string,
): Promise<{ ok: boolean; error?: string }> {
  try {
    await api(`/leads/${id}`, { method: "PATCH", body: cambios, tenant });
    // La nota fijada y las etiquetas quedan en el historial (CRM, 2026-10-13).
    invalidar(prefijoHistorial(id));
    // Una etiqueta nueva tiene que aparecer al autocompletar y en los filtros.
    if (cambios.etiquetas) invalidar("etiquetas@");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "No se pudo guardar" };
  }
}

export interface Mensaje {
  id: string;
  direccion: "entrante" | "saliente";
  contenido: string;
  canal: string;
  creadoEn: string;
  // Estado del envío ('enviado' | 'fallido'): el panel marca los fallidos.
  estado?: string;
  /** Por qué WhatsApp no lo entregó (fuera de las 24 h, número sin WhatsApp…). */
  motivoFallo?: string;
  origen?: string; // ia | ia_aprobada | ia_editada | humano | fija | sistema
}

export interface LeadDetalle extends Lead {
  mensajes: Mensaje[];
  /** Con `ultimos`: cuántos mensajes tiene la conversación en total. */
  totalMensajes?: number;
  /** Cuándo escribió el cliente por última vez: abre o cierra la ventana de 24 h. */
  ultimoEntranteEn?: string | null;
  adsClickId?: string | null;
  /**
   * LA PRÓXIMA REUNIÓN AGENDADA CON ESTE LEAD (2026-10-09). La ficha la
   * muestra con "Unirse" y "Ver en agenda". Opcional: un backend anterior no
   * la manda, y entonces la ficha simplemente no pinta la tarjeta.
   */
  proximaCita?: ProximaCita | null;
  /**
   * EL PRÓXIMO PASO CON ESTE LEAD (CRM fase 1, 2026-10-13): la tarea
   * pendiente más próxima. `undefined` = un backend anterior que todavía no
   * la manda, y entonces la ficha no pinta la tarjeta; `null` = no hay.
   */
  proximaTarea?: TareaDto | null;
}

export interface ProximaCita {
  id: string;
  inicio: string;
  fin: string;
  meetLink: string | null;
  atiende: string | null;
}

export interface Comision {
  id: string;
  estado: string;
  monto: number;
  leadId: string;
  creadoEn: string;
  // El backend incluye el lead (nombre para mostrar en Reportes). El
  // contacto, para cuando no hay nombre (el backend aún no lo manda: sin él,
  // queda "Sin nombre").
  lead?: { id: string; nombre: string | null; canalOrigen?: string; contactoExterno?: string | null };
}

// Marca una comisión como cobrada (o cambia su estado). Backend: PATCH /comisiones/:id.
export async function actualizarComision(
  id: string,
  estado: "pendiente" | "pagada",
): Promise<{ ok: boolean; error?: string }> {
  try {
    await api(`/comisiones/${id}`, { method: "PATCH", body: { estado } });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "No se pudo actualizar" };
  }
}

export interface Resumen {
  leadsActivos: number;
  calientesSinAtender: number;
  ventasCerradas: number;
  /**
   * LAS REUNIONES DE HOY (2026-10-09). Opcional: hasta que el backend lo
   * mande, Inicio las arma con `listarAgenda` del día.
   */
  reuniones?: {
    hoy: number;
    proxima: null | { id: string; inicio: string; fin: string; meetLink: string | null; leadId: string; nombre: string | null };
  };
  /** Leads que esperan a una persona (escalados). Opcional, como `reuniones`. */
  paraAtender?: number;
}

/**
 * Las ciudades que este negocio REALMENTE tiene, con cuantos leads hay en cada
 * una.
 *
 * No se ofrece un desplegable con los 25 departamentos del Peru: 23
 * devolverian cero y el dueno terminaria probando a ciegas cual de sus botones
 * tiene gente. Con el conteo ve "Tacna (48)" y sabe a que le apunta antes de
 * mandar nada.
 */
export async function ciudadesDeLeads(
  tenant?: string,
): Promise<Array<{ ciudad: string; cuantos: number }>> {
  try {
    const r: { items: Array<{ ciudad: string; cuantos: number }> } = await api(
      "/leads/ciudades",
      { tenant },
    );
    return r.items ?? [];
  } catch {
    // Sin ciudades no se muestra la fila: es un filtro de mas, no un error que
    // valga romperle la pantalla al que vino a mandar una campana.
    return [];
  }
}

export async function listarLeads(
  filtros?: {
    estado?: string;
    nivel?: string;
    /**
     * CLIENTES QUE YA VOLVIERON (2026-09-09). Cuenta pedidos ENTREGADOS:
     * `minPedidos: 4` trae a los que compraron cuatro veces o más — la
     * audiencia que mejor convierte en una campaña.
     */
    minPedidos?: number;
    /**
     * LOS DOS EXTREMOS DEL EJE TEMPORAL (2026-09-16), y son usos opuestos:
     *  · `dias: 30`         → los que SI escribieron hace poco (bandeja viva).
     *  · `inactivoDias: 60` → los que NO vuelven hace dos meses, que es la
     *    campana que mas rinde: recuperar al que se fue.
     */
    dias?: number;
    inactivoDias?: number;
    /** De donde escribe el lead: "Tacna". Sale de su ubicacion o su delivery. */
    ciudad?: string;
  },
  tenant?: string,
): Promise<Lead[]> {
  // El backend pagina por cursor (máx 100 por página). Seguimos el cursor hasta
  // agotar para que el pipeline no se quede con solo la primera página (antes
  // mostraba máx 20 leads en total). Tope de seguridad: 20 páginas (2000 leads)
  // para no colgar el navegador si el volumen es enorme.
  const acumulado: Lead[] = [];
  let cursor: string | null = null;
  for (let pagina = 0; pagina < 20; pagina++) {
    const qs = new URLSearchParams();
    if (filtros?.estado) qs.set("estado", filtros.estado);
    if (filtros?.nivel) qs.set("nivel", filtros.nivel);
    if (filtros?.minPedidos) qs.set("minPedidos", String(filtros.minPedidos));
    if (filtros?.dias) qs.set("dias", String(filtros.dias));
    if (filtros?.inactivoDias) qs.set("inactivoDias", String(filtros.inactivoDias));
    if (filtros?.ciudad) qs.set("ciudad", filtros.ciudad);
    qs.set("limit", "100");
    if (cursor) qs.set("cursor", cursor);
    const r: { items: Lead[]; siguienteCursor: string | null } = await api(
      `/leads?${qs.toString()}`,
      { tenant },
    );
    acumulado.push(...r.items);
    if (!r.siguienteCursor) break;
    cursor = r.siguienteCursor;
  }
  return acumulado;
}

export interface FiltrosListaLeads {
  estado?: string;
  nivel?: string;
  /** El backend puede no filtrarlo todavía: la pantalla vuelve a filtrar en el cliente. */
  origen?: string;
  /**
   * LOS FILTROS DEL CRM (fase 2, 2026-10-13), ya armados como pares
   * `[clave, valor]` (ver `paresServidor` en lib/crm-filtros.ts): `q`,
   * `etiqueta` (repetible), `asignadoA`, `sinRespuesta`, `dias`,
   * `inactivoDias`, `orden`. Un backend que no los conoce los ignora y la
   * pantalla vuelve a filtrar en el cliente.
   */
  crm?: Array<[string, string]>;
}

function sumarPares(qs: URLSearchParams, pares?: Array<[string, string]>): void {
  for (const [k, v] of pares ?? []) qs.append(k, v);
}

/**
 * UNA PÁGINA DE LEADS CON FILTROS (2026-10-09). `listarLeads` baja hasta 20
 * páginas EN SERIE antes de devolver nada; Leads y Seguimiento esperaban todo
 * eso para pintar la primera tarjeta, y otra vez en cada chip de filtro. Con
 * esto pintan la primera página al instante y suman el resto detrás (mismo
 * patrón que Conversaciones, ver `cargarProgresivo`).
 */
export async function paginaLeadsFiltrada(
  filtros: FiltrosListaLeads,
  cursor: string | null,
  limite = 100,
  tenant?: string,
): Promise<{ items: Lead[]; siguienteCursor: string | null }> {
  const qs = new URLSearchParams({ limit: String(limite) });
  if (filtros.estado) qs.set("estado", filtros.estado);
  if (filtros.nivel) qs.set("nivel", filtros.nivel);
  // "directo" es SIN etiqueta: el backend compara exacto contra
  // `origenEtiqueta` y no lo encontraría. Ese se filtra solo en el cliente.
  if (filtros.origen && filtros.origen !== "directo") qs.set("origen", filtros.origen);
  sumarPares(qs, filtros.crm);
  if (cursor) qs.set("cursor", cursor);
  return api(`/leads?${qs.toString()}`, { tenant });
}

/** Lo mismo para la vista de todos los negocios juntos. */
export async function paginaBandejaGlobalFiltrada(
  filtros: FiltrosListaLeads & {
    tenantId?: string;
    /**
     * Búsqueda EN EL SERVIDOR por nombre o contacto (2026-10-13). El backend
     * compara con ILIKE, sin normalizar dígitos: un teléfono conviene
     * mandarlo solo con sus dígitos (ver `terminoParaServidor`).
     */
    q?: string;
  },
  cursor: string | null,
  limite = 100,
): Promise<{ negocios: NegocioBandeja[]; items: LeadGlobal[]; siguienteCursor: string | null }> {
  // El backend admite hasta 100 por página: con más responde 400.
  const qs = new URLSearchParams({ limit: String(Math.min(100, Math.max(1, limite))) });
  if (filtros.q?.trim()) qs.set("q", filtros.q.trim().slice(0, 80));
  if (filtros.estado) qs.set("estado", filtros.estado);
  if (filtros.nivel) qs.set("nivel", filtros.nivel);
  if (filtros.origen && filtros.origen !== "directo") qs.set("origen", filtros.origen);
  if (filtros.tenantId) qs.set("tenantId", filtros.tenantId);
  // `q` ya va arriba (con su recorte): los pares del CRM no lo repiten.
  sumarPares(qs, filtros.crm?.filter(([k]) => !(k === "q" && qs.has("q"))));
  if (cursor) qs.set("cursor", cursor);
  return api(`/bandeja-global?${qs.toString()}`, { conEmpresa: false });
}

/**
 * Baja una lista paginada SIN esperar al final: entrega la primera página en
 * cuanto llega (`primera: true`) y después cada página siguiente. `seguir()`
 * en `false` la corta (la pantalla cambió de filtro o se desmontó). Tope de 20
 * páginas, como siempre.
 */
export async function cargarProgresivo<T, R extends { items: T[]; siguienteCursor: string | null }>(
  pedirPagina: (cursor: string | null) => Promise<R>,
  alPaso: (items: T[], info: { primera: boolean; ultima: boolean; respuesta: R }) => void,
  seguir: () => boolean = () => true,
): Promise<void> {
  let r = await pedirPagina(null);
  if (!seguir()) return;
  alPaso(r.items, { primera: true, ultima: !r.siguienteCursor, respuesta: r });
  for (let pagina = 1; pagina < 20 && r.siguienteCursor; pagina++) {
    r = await pedirPagina(r.siguienteCursor);
    if (!seguir()) return;
    alPaso(r.items, { primera: false, ultima: !r.siguienteCursor || pagina === 19, respuesta: r });
  }
}

// Crea un lead a mano (contacto conocido en la calle / referido). Canal
// 'externo', origen 'manual'. `tenantId` (opcional): en la bandeja global el
// modal deja elegir a QUÉ negocio entra el lead sin cambiar la empresa activa.
export async function crearLeadManual(input: {
  nombre: string;
  contacto: string;
  nota?: string;
  tenantId?: string;
}): Promise<{ ok: boolean; leadId?: string; error?: string }> {
  const { tenantId, ...body } = input;
  try {
    const r = await api<{ id: string }>("/leads", { method: "POST", body, tenant: tenantId });
    return { ok: true, leadId: r.id };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "No se pudo crear el lead" };
  }
}

// ── Bandeja global (CRM unificado) ──────────────────────────
// Leads de TODOS los negocios del usuario en una lista (backend:
// GET /bandeja-global, identidad de plataforma — sin X-Tenant-Id). Cada lead
// trae su tenantId + negocioNombre para etiquetar la tarjeta y para que, al
// abrirlo, el panel cambie la empresa activa a la del lead.

export interface NegocioBandeja {
  tenantId: string;
  nombre: string;
}

export interface LeadGlobal extends Lead {
  tenantId: string;
  negocioNombre: string;
}

// Solo la lista de negocios de captación del usuario (sin traer leads):
// alimenta la barra de negocios del modo global y los pickers.
export async function negociosGlobal(): Promise<NegocioBandeja[]> {
  try {
    const r = await api<{ negocios: NegocioBandeja[] }>("/bandeja-global?limit=1", { conEmpresa: false });
    return r.negocios;
  } catch {
    return [];
  }
}

export async function listarBandejaGlobal(filtros?: {
  estado?: string;
  nivel?: string;
  tenantId?: string;
}): Promise<{ negocios: NegocioBandeja[]; leads: LeadGlobal[] }> {
  // Mismo esquema de paginación por cursor que `listarLeads` (máx 100 por
  // página, tope de seguridad de 20 páginas).
  const leads: LeadGlobal[] = [];
  let negocios: NegocioBandeja[] = [];
  let cursor: string | null = null;
  for (let pagina = 0; pagina < 20; pagina++) {
    const qs = new URLSearchParams();
    if (filtros?.estado) qs.set("estado", filtros.estado);
    if (filtros?.nivel) qs.set("nivel", filtros.nivel);
    if (filtros?.tenantId) qs.set("tenantId", filtros.tenantId);
    qs.set("limit", "100");
    if (cursor) qs.set("cursor", cursor);
    const r: {
      negocios: NegocioBandeja[];
      items: LeadGlobal[];
      siguienteCursor: string | null;
    } = await api(`/bandeja-global?${qs.toString()}`, { conEmpresa: false });
    negocios = r.negocios;
    leads.push(...r.items);
    if (!r.siguienteCursor) break;
    cursor = r.siguienteCursor;
  }
  return { negocios, leads };
}

/**
 * UNA PÁGINA de la bandeja (2026-09-25): la bandeja muestra la primera apenas
 * llega y suma las demás detrás (ver lib/bandeja-rapida.ts), en vez de esperar
 * a bajar las 20 en serie.
 */
export async function paginaLeads(cursor: string | null, limite = 100): Promise<{ items: Lead[]; siguienteCursor: string | null }> {
  const qs = new URLSearchParams({ limit: String(limite) });
  if (cursor) qs.set("cursor", cursor);
  return api(`/leads?${qs.toString()}`);
}

export async function paginaBandejaGlobal(
  cursor: string | null,
  limite = 100,
): Promise<{ negocios: NegocioBandeja[]; items: LeadGlobal[]; siguienteCursor: string | null }> {
  const qs = new URLSearchParams({ limit: String(limite) });
  if (cursor) qs.set("cursor", cursor);
  return api(`/bandeja-global?${qs.toString()}`, { conEmpresa: false });
}

// Solo los últimos N leads (primera página) — para "Actividad reciente" del
// Inicio sin pagar el costo de paginar toda la bandeja.
export async function leadsRecientes(n = 5): Promise<Lead[]> {
  try {
    const r = await api<{ items: Lead[] }>(`/leads?limit=${Math.min(20, Math.max(1, n))}`);
    return r.items.slice(0, n);
  } catch {
    return [];
  }
}

export async function obtenerLead(id: string, tenant?: string, ultimos?: number): Promise<LeadDetalle | null> {
  try {
    // `ultimos`: solo los N más recientes (ver lib/chat-tramos.ts). Sin él,
    // todo el historial, como siempre.
    return await api<LeadDetalle>(`/leads/${id}${ultimos ? `?ultimos=${ultimos}` : ""}`, { tenant });
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

/**
 * Manda una FOTO o un VIDEO por WhatsApp desde el chat (2026-09-25). El
 * servidor lo convierte y comprime para WhatsApp; puede tardar unos segundos.
 */
export async function enviarMediaLead(
  id: string, archivo: string, caption?: string, tenant?: string,
): Promise<{ ok: boolean; error?: string; comprimido?: boolean; pesoMB?: number }> {
  try {
    const r = await api<{ ok: boolean; comprimido?: boolean; pesoMB?: number }>(`/leads/${id}/media`, {
      method: "POST", body: { archivo, ...(caption?.trim() ? { caption: caption.trim() } : {}) }, tenant,
    });
    return { ok: true, comprimido: r?.comprimido, pesoMB: r?.pesoMB };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "No se pudo enviar el archivo." };
  }
}

/** Las acciones que el servidor anota en el historial del lead (CRM, 2026-10-13). */
const ACCIONES_CON_HISTORIAL = new Set(["mover_etapa", "asignar", "marcar_ganado", "descartar"]);

export async function accionLead(
  id: string,
  accion: {
    tipo:
      | "aprobar_borrador" | "marcar_ganado" | "descartar" | "responder" | "mover_etapa"
      // Rediseño 2026-08-04: toggle del chatbot por conversación + borrador a demanda.
      | "pausar_bot" | "activar_bot" | "sugerir_respuesta"
      // Buzón: tomar/soltar conversación.
      | "asignar"
      // Compositor: corregir el texto escrito (ortografía/tono) sin enviarlo.
      | "corregir_texto";
    texto?: string;
    monto?: number;
    // mover_etapa: mover a mano entre etapas abiertas (o reabrir un terminal).
    etapa?: "nuevo" | "nutriendo" | "escalado";
    // mover_etapa a una etapa PERSONALIZADA del negocio.
    etapaId?: string;
    // asignar: "yo" | usuarioId | null (soltar).
    asignarA?: string | null;
    // Tono del compositor (sugerir_respuesta / corregir_texto).
    tono?: "formal" | "cercano" | "directo" | "alegre";
    /**
     * sugerir_respuesta desde una OPORTUNIDAD del día (CRM fase 3): el
     * objetivo del mensaje ("reagendar la reunión que se perdió"…). Un
     * backend anterior lo ignora y sugiere como siempre.
     */
    motivo?: OportunidadDia["tipo"];
  },
  tenant?: string,
): Promise<{ ok: boolean; error?: string; borrador?: string; texto?: string }> {
  try {
    const r = await api<{ ok: boolean; borrador?: string; texto?: string }>(
      `/leads/${id}/acciones`,
      { method: "POST", body: accion, tenant },
    );
    if (ACCIONES_CON_HISTORIAL.has(accion.tipo)) invalidar(prefijoHistorial(id));
    return { ok: true, borrador: r?.borrador, texto: r?.texto };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : "No se pudo completar la acción",
    };
  }
}

export async function obtenerComisiones(): Promise<{
  items: Comision[];
  resumen: Record<string, number>;
}> {
  return api<{ items: Comision[]; resumen: Record<string, number> }>(
    "/comisiones",
  );
}

export async function obtenerResumen(tenant?: string): Promise<Resumen> {
  // Sin maxEdad: solo se juntan las consultas simultáneas (Inicio y la campana
  // lo piden a la vez al entrar). Cada lectura sigue siendo fresca.
  return pedir(claveNegocio("resumen", tenant), () => api<Resumen>("/resumen", { tenant }));
}

// ── Reportes de ventas ──────────────────────────────────────
/** Un escalón del embudo. `quedan` = cuántos LLEGARON hasta acá. */
export interface EscalonEmbudo {
  etapa: "escribieron" | "conversaron" | "atendidos" | "cerraron";
  titulo: string;
  quedan: number;
  seCayeron: number;  // cuántos no pasaron desde la etapa anterior
  pasaron: number;    // proporción 0..1 contra la etapa ANTERIOR, no contra el total
}

export interface ReporteNegocio {
  comisiones: { ganada: number; porCobrar: number; total: number };
  leadsPorNivel: Record<string, number>;
  cierre: { ganados: number; perdidos: number; enJuego: number; tasa: number };
  evolucion: { mes: string; comisiones: number; ventas: number }[];
  leadsPorOrigen: Record<string, number>; // de dónde vienen (ad:..., comentario, directo)
  embudo: EscalonEmbudo[];                // dónde se caen las ventas
}
export async function obtenerReporteNegocio(): Promise<ReporteNegocio | null> {
  try { return await api<ReporteNegocio>("/reportes/negocio"); } catch { return null; }
}

/**
 * QUE ANUNCIO DA DE COMER Y CUAL SOLO GASTA (2026-09-17).
 *
 * Cruza el gasto real de Meta con las ventas ENTREGADAS de los leads que trajo
 * cada anuncio. `roas` en null significa "no pudimos leer el gasto", que es
 * distinto de cero: cero es "gaste y no vendi".
 */
export interface FilaAnuncioReporte {
  gastoConocido: boolean;
  interesados: number;
  nombre: string;
  origen: string;
  leads: number;
  compradores: number;
  ventasCentavos: number;
  conversion: number;
  gastoCentavos: number;
  roas: number | null;
  costoPorVentaCentavos: number | null;
  /** Para distinguir copias del mismo anuncio (2026-10-07). */
  campania?: string;
  conjunto?: string;
  desde?: string;
  hasta?: string;
  activo?: boolean;
}
export interface ReporteAnuncios {
  periodo: { desde: string; hasta: string; dias: number; descripcion?: string };
  actualizadoEn: string | null;
  moneda: string | null;
  ventasMoneda?: "PEN";
  ventasMedidas: boolean;
  resultado: { tipo: "pedidos" | "leads"; etiqueta: string };
  aviso: string | null;
  filas: FilaAnuncioReporte[];
  organicos: { leads: number; compradores: number; ventasCentavos: number };
  gastoTotalCentavos: number;
  sinGasto: boolean;
}
export async function obtenerReporteAnuncios(
  dias = 30,
  tenant?: string,
): Promise<ReporteAnuncios | null> {
  return api<ReporteAnuncios>(`/reportes/anuncios?dias=${dias}`, { tenant });
}

// Simula un lead entrante desde un anuncio (para probar el tracking sin Meta).
export async function simularLeadAd(campania: string): Promise<{ ok: boolean; error?: string }> {
  try {
    await api("/ads/simular-lead", { method: "POST", body: { campania, nombre: "Cliente de un ad" } });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "No se pudo simular" };
  }
}

export interface ReporteGlobalNegocio {
  tenantId: string; nombre: string; ganada: number; porCobrar: number; ventas: number;
}
export interface ReporteGlobal {
  totalGanada: number; totalPorCobrar: number; totalVentas: number;
  negocios: ReporteGlobalNegocio[];
}
export async function obtenerReporteGlobal(): Promise<ReporteGlobal | null> {
  // Cruza todos los negocios del usuario: sin empresa activa (conEmpresa:false).
  try { return await api<ReporteGlobal>("/reportes/global", { conEmpresa: false }); } catch { return null; }
}

export interface Alerta {
  tipo: "umbral" | "bloqueo";
  usado: number;
  limite: number;
  mensaje: string;
  ts: string;
}

// Avisos reales del backend: cuota por agotarse (umbral) o bot pausado por falta
// de saldo (bloqueo). Devuelve [] si no hay o si falla (no rompe la campana).
export async function obtenerAlertas(tenant?: string): Promise<Alerta[]> {
  try {
    return await api<Alerta[]>("/alertas", { tenant });
  } catch {
    return [];
  }
}

export interface Uso {
  plan: string;
  // Unidad REAL de cobro: clientes únicos atendidos por la IA este mes.
  clientes?: { usados: number; limite: number; restante: number };
  /**
   * Cupo de PEDIDOS del mes — solo en planes de restaurante.
   *
   * `null`/ausente = el plan no cuenta pedidos (captación: un contador de
   * pedidos ahí es ruido). `limite: 0` = ilimitado (plan Full).
   *
   * Opcional además de nullable: durante un deploy el backend viejo todavía no
   * manda el campo.
   */
  pedidos?: { usados: number; limite: number; restante: number } | null;
  bolsa: {
    mensual: { total: number; usado: number; restante: number };
    prepago: { total: number; restante: number };
    totalDisponible: number;
    seResetea: string; // fecha ISO del reseteo
  };
}

// Consumo del plan: cuántas "respuestas" (hits) le quedan al tenant activo.
export async function obtenerUso(): Promise<Uso | null> {
  try {
    return await api<Uso>("/uso");
  } catch {
    return null;
  }
}

export interface Catalogo {
  planes: Record<string, { hitsMes: number; maxCanales: number; precioCentavos: number }>;
  recargaDinamica: { minHits: number; tramos: { hastaHits: number; centavosPorHit: number }[] };
}

/**
 * EL REPORTE DE UN RESTAURANTE (2026-09-01).
 *
 * Distinto del de captación (`ReporteNegocio`), que resume leads y embudo de
 * ventas: un restaurante no tiene leads, tiene pedidos. Todo sale de pedidos
 * ENTREGADOS —la venta real, no la promesa— y con el día calendario de Perú.
 *
 * El backend ya lo servía desde julio en `GET /reportes/pedidos`; lo que
 * faltaba era la pantalla.
 */
export interface ReportePedidos {
  desde: string;
  hasta: string;
  totales: {
    pedidos: number;
    totalCentavos: number;
    ticketPromedioCentavos: number;
    cancelados: number;
    /** Preguntas que el bot no resolvió y contestó el dueño a mano. */
    preguntasAMano: number;
  };
  /** Dónde se caen las conversaciones: no es lo mismo perder gente eligiendo que al pagar. */
  embudo: { etapa: string; llegaron: number; siguieron: number }[];
  serie: { dia: string; pedidos: number; totalCentavos: number }[];
  topPlatos: { nombre: string; cantidad: number; totalCentavos: number }[];
  porModalidad: { modalidad: string; pedidos: number; totalCentavos: number }[];
}

export async function reportePedidos(
  preset: "hoy" | "semana" | "mes" = "semana",
): Promise<ReportePedidos | null> {
  try {
    return await api<ReportePedidos>(`/reportes/pedidos?preset=${preset}`);
  } catch {
    // `null` y no una excepción: la pantalla muestra su estado de error y el
    // resto del panel sigue andando.
    return null;
  }
}

export interface FeaturesPlan {
  ia: boolean;
  equipo: boolean;
  reportesAvanzados: boolean;
  nodosAvanzados: boolean;
  marketplace: boolean;
  maxFlujos: number;
  /**
   * El bloque de marketing: campañas, recompra automática, promos que el bot
   * ofrece solo y anuncios (2026-08-31). Es lo que trae el plan Full.
   *
   * Opcional a propósito: si el backend todavía no lo manda, `undefined` se
   * trata como "sí lo tiene" en las pantallas, y el corte real igual lo hace
   * el backend con un 402. Al revés —asumir que NO— le escondería la sección
   * a quien sí la paga cada vez que el panel salga antes que el backend.
   */
  marketing?: boolean;
}

export type RitmoSeguimiento = "suave" | "normal" | "insistente";

export interface MiPlan {
  plan: string;
  insistencia: "poca" | "normal" | "mucha";
  botActivo: boolean;
  iaActiva: boolean;
  ritmoSeguimiento: RitmoSeguimiento;
  comentariosActivo: boolean;
  comentariosMensaje: string;
  // Rescate del que preguntó y no volvió (2026-09-17).
  rescateActivo?: boolean;
  rescateMensaje?: string;
  rescateNivelMinimo?: "caliente" | "tibio";
  // Seguimiento del lead escalado que no agendó (2026-09-18).
  seguimientoEscaladoActivo?: boolean;
  seguimientoEscaladoMensaje?: string;
  // Alertas de anuncios (a qué WhatsApp) y tope de gasto (2026-09-17).
  alertasAnunciosA?: string | null;
  adsTopeMax?: number;
  comisionTipo: "porcentaje" | "fijo";
  comisionValor: number;
  features: FeaturesPlan;
}

export async function obtenerCatalogo(): Promise<Catalogo | null> {
  try {
    return await api<Catalogo>("/catalogo", { conAuth: false, conEmpresa: false });
  } catch {
    return null;
  }
}

// `tenant`: el plan de ESE negocio, no de la empresa activa (2026-09-22).
// Marketing lo necesita: el candado se decide por el negocio enfocado en sus
// chips, y la activa puede ser otro negocio que quedó de otra sección.
export async function obtenerMiPlan(tenant?: string): Promise<MiPlan | null> {
  try {
    // Junta las consultas simultáneas y reutiliza solo 5 s: los editores leen
    // y después escriben, y tienen que leer lo último (cada guardado invalida).
    // Las lecturas de "¿tiene esta feature?" usan `miPlanCacheado` (30 s).
    return await pedir(claveNegocio("mi-plan", tenant), () => api<MiPlan>("/mi-plan", { tenant }), { maxEdadMs: 5_000 });
  } catch {
    return null;
  }
}

/**
 * EL PLAN PARA DECIDIR QUÉ SE MUESTRA (2026-10-09): candados de Marketing,
 * Reportes y Equipo, y las etapas del embudo. Se reutiliza 30 s y cualquier
 * guardado lo invalida. Lanza si falla (cada quien decide su respaldo).
 */
export function miPlanCacheado(tenant?: string): Promise<MiPlan> {
  return pedir(claveNegocio("mi-plan", tenant), () => api<MiPlan>("/mi-plan", { tenant }), { maxEdadMs: 30_000 });
}

/** Comentarios necesita distinguir error de carga de ausencia de configuración. */
export function obtenerMiPlanComentarios(tenant?: string): Promise<MiPlan> {
  return api<MiPlan>("/mi-plan", { tenant });
}

export async function guardarMiPlan(cfg: {
  insistencia?: "poca" | "normal" | "mucha";
  botActivo?: boolean;
  iaActiva?: boolean;
  ritmoSeguimiento?: RitmoSeguimiento;
  comentariosActivo?: boolean;
  comentariosMensaje?: string;
  rescateActivo?: boolean;
  rescateMensaje?: string;
  rescateNivelMinimo?: "caliente" | "tibio";
  seguimientoEscaladoActivo?: boolean;
  seguimientoEscaladoMensaje?: string;
  alertasAnunciosA?: string | null;
  adsTopeMax?: number;
  comisionTipo?: "porcentaje" | "fijo";
  comisionValor?: number;
}, tenant?: string): Promise<{ ok: boolean; error?: string }> {
  try {
    await api("/mi-plan", { method: "PATCH", body: cfg, tenant });
    invalidar("mi-plan@");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "No se pudo guardar" };
  }
}

export async function iniciarRecarga(
  hits: number,
  email: string,
  sourceId: string,
): Promise<{ ok: boolean; error?: string }> {
  try {
    await api("/recargas", { method: "POST", body: { hits, email, sourceId } });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "No se pudo procesar el pago" };
  }
}

// ─── SUSCRIPCIÓN A UN PLAN (2026-08-18) ─────────────────────────────────────

export type Periodicidad = "mensual" | "anual";

export interface PlanDisponible {
  id: string;
  precioCentavos: number;
  pedidosMes: number;
  /**
   * El pago anual. OPCIONAL a propósito: durante un deploy el backend viejo
   * todavía no lo manda, y sin esto la pantalla del plan se cae entera.
   */
  anual?: {
    precioCentavos: number;
    ahorroCentavos: number;
    /** Lo que sale por mes pagando anual: el número con el que se compara. */
    equivalenteMensualCentavos: number;
    mesesGratis: number;
  };
  /**
   * Lo que cuesta CADA local extra en este plan, y el total con los que el
   * negocio ya tiene (2026-08-31).
   *
   * Sin esto el dueño de tres locales compara planes con un precio que no es
   * el que va a pagar, y se entera del real recién en el checkout.
   *
   * Opcionales: un backend viejo no los manda y ahí no se muestra el bloque de
   * locales — mejor eso que un "S/0 por local", que sería mentira.
   */
  porSedeExtraCentavos?: number;
  precioConSedesCentavos?: number;
}

/** El desglose de locales del negocio (2026-08-31). */
export interface SedesSuscripcion {
  /** Los que tiene activos hoy. */
  activas: number;
  /**
   * Los que se FACTURAN, que no es lo mismo: el primero va incluido y los que
   * ya tenía antes de que esto saliera quedan gratis para siempre.
   */
  cobrables: number;
  gratis: number;
  porSedeExtraCentavos: number;
}

export interface EstadoSuscripcion {
  plan: string;
  periodicidad: Periodicidad;
  /** 'activa' | 'en_gracia' | 'cancelada'. */
  estado: string;
  precioCentavos: number;
  vigenteHasta: string;
  fallaDesde: string | null;
  tarjetaUltimos4: string | null;
  tarjetaMarca: string | null;
  /** Cambio programado (2026-08-23): el plan al que pasa al cierre del ciclo. */
  planSiguiente?: string | null;
  periodicidadSiguiente?: Periodicidad | null;
}

export interface RespuestaSuscripcion {
  suscripcion: EstadoSuscripcion | null;
  /**
   * El plan vigente, venga de una suscripción con tarjeta o asignado a mano
   * (2026-08-20). `suscripcion` solo existe cuando alguien pagó por Culqi; los
   * planes que vendemos hablando viven en `Tenant.plan`, y sin este campo el
   * panel mostraba los tres planes sin marcar ninguno.
   *
   * Opcional: un backend viejo no lo manda y ahí se cae a `suscripcion.plan`.
   */
  planActual?: string | null;
  /** ¿Se cobra solo con tarjeta? Con `false` no hay renovación que cancelar. */
  cobroAutomatico?: boolean;
  disponibles: PlanDisponible[];
  /** Los locales del negocio y lo que suman. Opcional: backend viejo no lo manda. */
  sedes?: SedesSuscripcion;
  /** Sin esto el panel no puede tokenizar y no hay pago posible. */
  llavePublica: string | null;
}

export async function obtenerSuscripcion(): Promise<RespuestaSuscripcion | null> {
  try {
    return await api<RespuestaSuscripcion>("/suscripcion");
  } catch {
    return null;
  }
}

/**
 * Contrata un plan. El precio NO se manda: lo calcula el backend desde el
 * catálogo — quien pide el cobro no decide cuánto paga.
 */
export async function contratarPlan(datos: {
  plan: string;
  tokenId: string;
  email: string;
  nombre: string;
  periodicidad: Periodicidad;
}): Promise<{ ok: boolean; error?: string }> {
  try {
    await api("/suscripcion", { method: "POST", body: datos });
    return { ok: true };
  } catch (e) {
    // El mensaje de Culqi es accionable ("Tarjeta sin fondos"): se muestra
    // tal cual en vez de un "ocurrió un error".
    return { ok: false, error: e instanceof Error ? e.message : "No se pudo contratar el plan" };
  }
}

/**
 * Programa el cambio de plan para el CIERRE del ciclo (2026-08-23): no se
 * cobra nada hoy — la siguiente factura ya sale con el plan nuevo. No pide
 * tarjeta: la guardada sigue valiendo.
 */
export async function cambiarPlanProgramado(datos: {
  plan: string;
  periodicidad: Periodicidad;
}): Promise<{ ok: boolean; error?: string }> {
  try {
    await api("/suscripcion/cambio-plan", { method: "POST", body: datos });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "No se pudo programar el cambio" };
  }
}

export async function cancelarCambioPlan(): Promise<{ ok: boolean }> {
  try {
    await api("/suscripcion/cambio-plan", { method: "DELETE" });
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

export async function cancelarPlan(): Promise<{ ok: boolean; error?: string }> {
  try {
    await api("/suscripcion", { method: "DELETE" });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "No se pudo dar de baja" };
  }
}

export interface PagoSuscripcion {
  estado: string; // 'pagado' | 'fallido'
  montoCentavos: number;
  motivoFalla: string | null;
  creadoEn: string;
}

export async function historialPagos(): Promise<PagoSuscripcion[]> {
  try {
    const r = await api<{ pagos: PagoSuscripcion[] }>("/suscripcion/pagos");
    return r.pagos;
  } catch {
    return [];
  }
}

/** Cómo va la cocina ahora mismo, para el inicio de un restaurante. */
export interface ResumenPedidos {
  /** Pagados y esperando que la cocina los tome. */
  enCola: number;
  preparando: number;
  listos: number;
  enCamino: number;
  /** Vendido HOY, solo lo entregado. Céntimos. */
  hoyCentavos: number;
  hoyPedidos: number;
  /** Plata que anda en la calle o en una mesa: pedidos vivos que pagan al entregar. */
  efectivoPorCobrarCentavos?: number;
  efectivoPorCobrarPedidos?: number;
}

export async function resumenPedidos(): Promise<ResumenPedidos | null> {
  try {
    return await api<ResumenPedidos>("/pedidos-resumen");
  } catch {
    return null;
  }
}

// Lista las empresas del usuario EN VIVO desde el backend. La sesión cachea la
// lista del momento del login, así que un negocio nuevo (invitación, seed,
// creado en otro dispositivo) no aparecería sin este refresco.
export async function misEmpresas(): Promise<EmpresaResumen[]> {
  try {
    // Los restaurantes viven en Wappido: acá no se listan (ver lib/auth.ts).
    return empresasSinRestaurantes(await api<EmpresaResumen[]>("/empresas"));
  } catch {
    return [];
  }
}

// Crea el primer negocio del usuario (onboarding). El backend crea la empresa y
// hace owner al usuario. Actualizamos la sesión local con la nueva empresa y la
// dejamos activa, para que el panel la use al entrar.
export async function crearEmpresa(nombre: string, rubro?: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const empresa = await api<EmpresaResumen>("/empresas", { method: "POST", body: { nombre, rubro } });
    const sesion = leerSesion();
    if (sesion) {
      const yaEsta = sesion.empresas.some((e) => e.tenantId === empresa.tenantId);
      const empresas = yaEsta ? sesion.empresas : [...sesion.empresas, empresa];
      guardarSesion({ ...sesion, empresas });
      guardarEmpresaActiva(empresa.tenantId);
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "No se pudo crear el negocio" };
  }
}

// Flujos: editor visual de bots con nodos y conexiones (Fase 4).
export type NodoFlujo = { id: string; tipo: string; pos: { x: number; y: number }; datos: Record<string, unknown> };
export type ConexionFlujo = { id: string; desde: string; hacia: string; puerto?: string };
export type GrafoFlujo = { nodos: NodoFlujo[]; conexiones: ConexionFlujo[] };
// `canal`: en qué red corre el flujo — null = todas (histórico) o una
// específica; al entrar un mensaje, el flujo del canal GANA al general.
export type CanalFlujo = "whatsapp" | "instagram" | "messenger" | "tiktok" | null;
export interface Flujo { id: string; nombre: string; activo: boolean; canal: CanalFlujo; grafo: GrafoFlujo }

export async function listarFlujos(tenant?: string): Promise<Flujo[]> {
  try { return await api<Flujo[]>("/flujos", { tenant }); } catch { return []; }
}

export async function obtenerFlujo(id: string): Promise<Flujo | null> {
  try { return await api<Flujo>(`/flujos/${id}`); } catch { return null; }
}

export async function crearFlujo(
  nombre: string, grafo: GrafoFlujo, tenant?: string,
): Promise<{ ok: boolean; flujo?: Flujo; error?: string }> {
  try {
    const flujo = await api<Flujo>("/flujos", { method: "POST", body: { nombre, grafo }, tenant });
    return { ok: true, flujo };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : "No se pudo crear el flujo" }; }
}

export async function actualizarFlujo(
  id: string,
  cambios: { nombre?: string; activo?: boolean; grafo?: GrafoFlujo; canal?: CanalFlujo },
  tenant?: string,
): Promise<{ ok: boolean; error?: string }> {
  try {
    await api(`/flujos/${id}`, { method: "PATCH", body: cambios, tenant });
    return { ok: true };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : "No se pudo guardar" }; }
}

export async function eliminarFlujo(id: string, tenant?: string): Promise<{ ok: boolean }> {
  try { await api(`/flujos/${id}`, { method: "DELETE", tenant }); return { ok: true }; }
  catch { return { ok: false }; }
}

// ── Perfil de vendedor (marketplace) ───────────────────────
export interface Experiencia {
  cargo: string;
  lugar: string;
  desde: string;
  hasta: string;
}

export interface PerfilVendedor {
  nombre: string | null;
  bio: string;
  aniosExp: number;
  rubros: string[];
  fotoUrl: string;
  instagram: string;
  linkedin: string;
  whatsapp: string;
  telefono: string;
  email: string;
  ciudad: string;
  web: string;
  experiencia: Experiencia[];
  publico: boolean;
  ventasCerradas: number;
}

export async function miPerfilVendedor(): Promise<PerfilVendedor | null> {
  try { return await api<PerfilVendedor>("/vendedor/yo"); } catch { return null; }
}

export async function guardarPerfilVendedor(data: {
  bio: string; aniosExp: number; rubros: string[]; fotoUrl: string;
  instagram: string; linkedin: string; whatsapp: string;
  telefono: string; email: string; ciudad: string; web: string;
  experiencia: Experiencia[]; publico: boolean;
}): Promise<{ ok: boolean; error?: string }> {
  try {
    await api("/vendedor/yo", { method: "PUT", body: data });
    return { ok: true };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : "No se pudo guardar" }; }
}

// Sube una foto de perfil (data URL base64) y devuelve la URL pública guardada.
export async function subirFotoVendedor(imagen: string): Promise<{ ok: boolean; fotoUrl?: string; error?: string }> {
  try {
    const r = await api<{ fotoUrl: string }>("/vendedor/foto", { method: "POST", body: { imagen } });
    return { ok: true, fotoUrl: r.fotoUrl };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : "No se pudo subir la foto" }; }
}

// ── Equipo (trabajadores del negocio) ──────────────────────
export type RolMiembro = "owner" | "admin" | "agente" | "ventas" | "marketing" | "mozo" | "cocina" | "operador";
export interface MiembroEquipo {
  usuarioId: string; email: string; nombre: string | null; rol: RolMiembro;
  /** ¿Entra al reparto de leads por carga? (2026-10-05). Ausente = sí (backend viejo). */
  recibeLeads?: boolean;
}

/** Prende/apaga que esta persona reciba leads del reparto (solo administradores). */
export async function cambiarRecibeLeads(usuarioId: string, recibeLeads: boolean): Promise<{ ok: boolean; error?: string }> {
  try { await api(`/equipo/miembro/${usuarioId}/reparto`, { method: "PATCH", body: { recibeLeads } }); return { ok: true }; }
  catch (e) { return { ok: false, error: e instanceof Error ? e.message : "No se pudo guardar" }; }
}
export interface InvitacionPendiente { id: string; email: string; rol: RolMiembro; token: string; creadoEn: string }

export async function obtenerEquipo(tenant?: string): Promise<{ miembros: MiembroEquipo[]; invitaciones: InvitacionPendiente[] }> {
  try { return await api("/equipo", { tenant }); } catch { return { miembros: [], invitaciones: [] }; }
}

export async function invitarMiembro(email: string, rol: "admin" | "agente" | "ventas" | "marketing" | "mozo"): Promise<{ ok: boolean; token?: string; correoEnviado?: boolean; error?: string }> {
  try {
    const r = await api<{ ok: boolean; token: string; correoEnviado?: boolean }>("/equipo/invitar", { method: "POST", body: { email, rol } });
    return { ok: true, token: r.token, correoEnviado: r.correoEnviado };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : "No se pudo invitar" }; }
}

export async function cancelarInvitacion(id: string): Promise<{ ok: boolean }> {
  try { await api(`/equipo/invitacion/${id}`, { method: "DELETE" }); return { ok: true }; }
  catch { return { ok: false }; }
}

export async function quitarMiembro(usuarioId: string): Promise<{ ok: boolean; error?: string }> {
  try { await api(`/equipo/miembro/${usuarioId}`, { method: "DELETE" }); return { ok: true }; }
  catch (e) { return { ok: false, error: e instanceof Error ? e.message : "No se pudo quitar" }; }
}

// ── Negocio exportado a una vendedora (2026-09-25) ─────────
// El dueño "exporta" su negocio a una vendedora: ella opera una COPIA propia
// (su cuenta, su suscripción) con el mismo bot; el original sigue siendo del
// dueño y las conversaciones de la copia son de SU empresa, no de la de él.

export interface AjustesVendedora {
  nombreVendedora?: string;
  linkAgenda?: string;
  telefonoLlamadas?: string;
  horario?: string;
}

export async function exportarNegocio(
  email: string,
  nombreVendedora: string,
): Promise<{ ok: boolean; token?: string; correoEnviado?: boolean; error?: string }> {
  try {
    const r = await api<{ token: string; correoEnviado: boolean }>("/equipo/exportar", {
      method: "POST",
      body: { email, nombreVendedora },
    });
    return { ok: true, ...r };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "No se pudo exportar" };
  }
}

export async function estadoExportacion(
  tenant?: string,
): Promise<{ exportado: boolean; origenNombre?: string; ajustes: AjustesVendedora | null }> {
  try {
    return await api("/exportacion/estado", { tenant });
  } catch {
    return { exportado: false, ajustes: null };
  }
}

export async function guardarAjustesVendedora(
  a: AjustesVendedora,
  tenant?: string,
): Promise<{ ok: boolean; error?: string }> {
  try {
    await api("/exportacion/ajustes", { method: "PUT", body: a, tenant });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "No se pudo guardar" };
  }
}

/**
 * QUÉ DICE ESTA INVITACIÓN, sin necesidad de tener cuenta (2026-08-21).
 *
 * Quien abre el link del correo puede no estar registrado —el caso normal de
 * un mozo—, así que esta consulta va SIN sesión. El backend devuelve lo
 * mínimo: a qué negocio, con qué rol y para qué correo.
 *
 * El correo importa: la invitación SOLO la acepta ese, y descubrirlo después
 * de crear la cuenta con otro es la peor forma de enterarse.
 */
export interface InvitacionAbierta {
  negocio: string;
  rol: RolMiembro;
  email: string;
  /**
   * `equipo` (invitación normal, se une AL negocio) o `exportacion` (crea una
   * COPIA del negocio a nombre de quien acepta — ver `exportarNegocio`).
   * Opcional: un backend viejo no lo manda y se trata como `equipo`.
   */
  tipo?: "equipo" | "exportacion";
}

export async function mirarInvitacion(
  token: string,
): Promise<{ ok: true; datos: InvitacionAbierta } | { ok: false; error: string }> {
  try {
    const r = await api<InvitacionAbierta>(`/equipo/invitacion/${encodeURIComponent(token)}`, {
      // Sin sesión ni empresa: es el punto de entrada de alguien que todavía
      // no tiene cuenta, y menos aún una empresa activa.
      conAuth: false,
      conEmpresa: false,
    });
    return { ok: true, datos: r };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "No pudimos leer la invitación" };
  }
}

export async function aceptarInvitacion(token: string): Promise<{ ok: boolean; tenantId?: string; error?: string }> {
  try {
    const r = await api<{ ok: boolean; tenantId: string }>("/equipo/aceptar", { method: "POST", body: { token } });
    return { ok: true, tenantId: r.tenantId };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : "No se pudo aceptar la invitación" }; }
}

// ── Entrenamiento por rubro (dataset para fine-tuning futuro) ─
export interface ProgresoRubro {
  rubro: string;
  ganados: number;
  perdidos: number;
  total: number;
  // Dataset estructurado (conversaciones completas) — el activo de fine-tuning.
  conversaciones: number;
  turnosProm: number;
  autoCerradas: number;
}

// Panel de super admin: sin empresa activa (conEmpresa:false), son datos de
// plataforma. El backend valida que el token sea de un super admin (403 si no).
export async function obtenerProgresoEntrenamiento(): Promise<ProgresoRubro[]> {
  try { return await api<ProgresoRubro[]>("/admin/entrenamiento", { conEmpresa: false }); }
  catch { return []; }
}

export interface MetricasPlataforma {
  negocios: number;
  negociosPorPlan: Record<string, number>;
  leads: { total: number; porNivel: Record<string, number>; porEstado: Record<string, number> };
  mensajes: number;
  ejemplosEntrenamiento: number;
}
export async function obtenerMetricasPlataforma(): Promise<MetricasPlataforma | null> {
  try { return await api<MetricasPlataforma>("/admin/metricas", { conEmpresa: false }); }
  catch { return null; }
}

export interface NegocioAdmin {
  id: string;
  nombre: string;
  plan: string;
  saldoPrepagoHits: number;
  leads: number;
  creadoEn: string;
}
export async function obtenerNegociosAdmin(): Promise<NegocioAdmin[]> {
  try { return await api<NegocioAdmin[]>("/admin/negocios", { conEmpresa: false }); }
  catch { return []; }
}

// ── Ventas y movimientos por restaurante (super admin, 2026-08-24) ──

export interface TramoVentas { pedidos: number; solesCentavos: number }

// Las señales de PUESTA EN MARCHA de un negocio: conectó WhatsApp, armó su
// carta, puede cobrar... El super admin distingue de un vistazo al que vende
// poco del que nunca arrancó.
export interface SenalesNegocio {
  whatsapp: boolean;
  platos: number;
  cartaWeb: boolean;
  pagos: boolean;
  mesas: number;
  redes: boolean;
}

/** `leadai` | `sania` | `fitcore`. Ver `productoDe` en el backend. */
export type ProductoDelNegocio = "leadai" | "sania" | "fitcore";

export interface VentasNegocioAdmin {
  tenantId: string;
  nombre: string;
  plan: string;
  hoy: TramoVentas;
  dias7: TramoVentas;
  dias30: TramoVentas;
  senales: SenalesNegocio;
  /**
   * De qué producto es este negocio (2026-08-27).
   *
   * Las clínicas con Sania tienen que existir como tenant —es la unidad del
   * bot— pero no son clientes del panel. Sin esto, sus pedidos y leads se
   * sumaban a los de LeadAI y el tablero contestaba otra pregunta.
   *
   * OPCIONAL A PROPÓSITO: un backend viejo no lo manda y la tabla tiene que
   * seguir funcionando; se asume `leadai`, que es no esconder a nadie.
   */
  producto?: ProductoDelNegocio;
}

export async function ventasAdmin(): Promise<VentasNegocioAdmin[]> {
  try {
    const r = await api<{ negocios: VentasNegocioAdmin[] }>("/admin/ventas", { conEmpresa: false });
    return r.negocios;
  } catch { return []; }
}

export interface MovimientosNegocioAdmin {
  tenantId: string;
  nombre: string;
  plan: string;
  resumen: { hoy: TramoVentas; dias7: TramoVentas; dias30: TramoVentas };
  porMetodo: { metodo: string; pedidos: number; solesCentavos: number }[];
  pedidos: {
    id: string;
    creadoEn: string;
    estado: string;
    pago: string;
    pagoMetodo: string | null;
    modalidad: string;
    mesa: string | null;
    canal: string;
    totalCentavos: number;
    items: string;
  }[];
  suscripcion: { plan: string; estado: string; vigenteHasta: string; planSiguiente: string | null } | null;
  recargas: { mensajesUltimos90: number; adsCentavosUltimos90: number };
  senales: SenalesNegocio;
  /** El rubro, para saber qué escalera de planes ofrecerle. */
  objetivo?: string;
}

export async function movimientosNegocioAdmin(id: string): Promise<MovimientosNegocioAdmin | null> {
  try {
    return await api<MovimientosNegocioAdmin>(`/admin/negocios/${id}/movimientos`, { conEmpresa: false });
  } catch { return null; }
}

// Cambiar el plan de un negocio a mano (super admin). Devuelve el error de la
// API tal cual: el backend valida que el plan sea de la escalera del rubro y
// su mensaje ya dice cuáles valen.
export async function cambiarPlanAdmin(
  id: string,
  plan: string,
): Promise<{ ok: true; plan: string; antes: string } | { ok: false; error: string }> {
  try {
    const r = await api<{ ok: true; plan: string; antes: string }>(
      `/admin/negocios/${id}/plan`,
      { method: "PATCH", body: { plan }, conEmpresa: false },
    );
    return r;
  } catch (e) {
    return { ok: false, error: e instanceof ApiError ? e.message : "No se pudo cambiar el plan" };
  }
}

// ── Simulador de chat (probar la IA desde el panel) ─────────
export interface RespuestaSimulador {
  nivelInteres: string;
  estado: string;
  mensajes: {
    direccion: "entrante" | "saliente";
    texto: string;
    botones?: { id: string; etiqueta: string }[];
  }[];
}

export async function simularMensaje(texto: string): Promise<RespuestaSimulador> {
  return api<RespuestaSimulador>("/simular-mensaje", { method: "POST", body: { texto } });
}

export async function resetSimulador(): Promise<{ ok: boolean }> {
  try { await api("/simular-reset", { method: "POST" }); return { ok: true }; }
  catch { return { ok: false }; }
}

// Trae la conversación de prueba ya existente (para no perderla al volver).
export async function obtenerHistorialSimulador(): Promise<RespuestaSimulador | null> {
  try { return await api<RespuestaSimulador>("/simular-historial"); } catch { return null; }
}

// ── Oportunidades (marketplace de referidos) ────────────────
export interface Oportunidad {
  id: string;
  rubro: string;
  titulo: string;
  descripcion: string;
  comision: string;
  zona: string;
  contacto: string;
  creadoEn: string;
  tomada: boolean;
}

export async function listarOportunidades(rubro?: string, tenant?: string): Promise<Oportunidad[]> {
  const qs = rubro ? `?rubro=${encodeURIComponent(rubro)}` : "";
  try { return await api<Oportunidad[]>(`/oportunidades${qs}`, { tenant }); } catch { return []; }
}

export async function tomarOportunidad(id: string, tenant?: string): Promise<{ ok: boolean }> {
  try { await api(`/oportunidades/${id}/tomar`, { method: "POST", tenant }); return { ok: true }; }
  catch { return { ok: false }; }
}

export async function soltarOportunidad(id: string, tenant?: string): Promise<{ ok: boolean }> {
  try { await api(`/oportunidades/${id}/tomar`, { method: "DELETE", tenant }); return { ok: true }; }
  catch { return { ok: false }; }
}

// Respuestas de un toque: las frases que la vendedora más usó (backend las
// aprende de su uso). Para reenviar sin escribir. [] si falla.
export async function obtenerFrasesRapidas(tenant?: string): Promise<{ id: string; texto: string }[]> {
  try { return await api<{ id: string; texto: string }[]>("/frases-rapidas", { tenant }); }
  catch { return []; }
}

// ── Canales (redes conectadas) ──────────────────────────────
export type TipoCanal = "whatsapp" | "instagram" | "messenger" | "tiktok" | "youtube";

export interface Canal {
  id: string;
  tipo: TipoCanal;
  cuentaExterna: string;   // número / handle / id de la cuenta conectada
  nombre: string | null;
  activo: boolean;
  /**
   * PAUSADO (2026-10-18): los mensajes siguen entrando y se guardan, pero el
   * bot no responde por aquí. null = funcionando. Ver pausarCanal.
   */
  pausadoEn?: string | null;
  creadoEn: string;
  // Canal COMPARTIDO: ids de otros negocios del dueño que atienden por este
  // mismo número (vacío = dedicado a este negocio).
  compartirCon: string[];
  /**
   * DE QUÉ LOCAL ES ESTE NÚMERO (2026-08-25).
   *
   * `null` = de toda la cadena: el pedido que entre por acá no sabe de qué
   * local es hasta que se resuelva. Con un local puesto, el pedido nace ahí y
   * el bot responde siempre por este número.
   */
  sucursalId?: string | null;
}

// `tenant` opcional: Publicar (vista global) consulta las redes del negocio
// ENFOCADO sin cambiar la empresa activa.
/**
 * LAS CUENTAS QUE AUTORIZÓ Y TODAVÍA NO ELIGIÓ (2026-08-27, bug de Jonathan).
 *
 * Meta devuelve todas las páginas que administra. Con más de una no se guarda
 * ninguna: quedan pendientes 10 minutos para que él elija cuál conectar —
 * antes se guardaban TODAS y le comían el cupo de canales de su plan.
 */
export interface CuentaPendiente {
  cuentaExterna: string;
  nombre: string | null;
}

export async function cuentasPendientes(tipo: TipoCanal): Promise<CuentaPendiente[]> {
  try {
    const r = await api<{ cuentas: CuentaPendiente[] }>(`/canales/${tipo}/pendientes`);
    return r.cuentas;
  } catch {
    // Sin pendientes no hay nada que elegir: es el caso normal.
    return [];
  }
}

export async function elegirCuenta(
  tipo: TipoCanal,
  cuentaExterna: string,
): Promise<{ ok: boolean; error?: string }> {
  try {
    await api(`/canales/${tipo}/elegir`, { method: "POST", body: { cuentaExterna } });
    invalidar("canales@");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "No se pudo conectar" };
  }
}

export async function listarCanales(tenant?: string): Promise<Canal[]> {
  try { return await api<Canal[]>("/canales", { tenant }); } catch { return []; }
}

/**
 * ¿ESTE NEGOCIO TIENE ALGÚN CANAL ACTIVO? (2026-10-09). Lo preguntaban Inicio,
 * Leads, Conversaciones y Seguimiento, cada uno por su lado y en cada visita,
 * solo para decidir si mostrar "Conectar WhatsApp". Se reutiliza 60 s.
 *
 * Si la consulta FALLA se responde `true`: ofrecerle conectar a quien ya
 * conectó es acusarlo de no haberlo hecho (`listarCanales` se traga el error
 * y devuelve `[]`, o sea "no tienes canal", justo al revés).
 */
export async function tieneCanalActivo(tenant?: string): Promise<boolean> {
  try {
    const cs = await pedir(claveNegocio("canales", tenant), () => api<Canal[]>("/canales", { tenant }), { maxEdadMs: 60_000 });
    return cs.some((c) => c.activo);
  } catch {
    return true;
  }
}

/** Las redes que el servidor tiene prendidas. Si falla, `[]`: no se ofrece lo que quizá no se pueda conectar. */
export async function tiposDeCanal(tenant?: string): Promise<string[]> {
  try { return (await api<{ tipo: string }[]>("/canales/tipos", { tenant })).map((t) => t.tipo); }
  catch { return []; }
}

export function listarCanalesComentarios(tenant?: string): Promise<Canal[]> {
  return api<Canal[]>("/canales", { tenant });
}

// URL de autorización OAuth para conectar una red (abre el popup de la red).
export async function obtenerUrlOAuth(tipo: TipoCanal): Promise<string | null> {
  try {
    const r = await api<{ url: string }>(`/canales/${tipo}/oauth/url`);
    return r.url;
  } catch { return null; }
}

// Activar/desactivar, renombrar o compartir un canal conectado.
export async function actualizarCanal(
  id: string,
  cambios: { activo?: boolean; nombre?: string; compartirCon?: string[]; sucursalId?: string | null },
): Promise<{ ok: boolean }> {
  try { await api(`/canales/${id}`, { method: "PATCH", body: cambios }); invalidar("canales@"); return { ok: true }; }
  catch { return { ok: false }; }
}

/**
 * PAUSAR / REACTIVAR (2026-10-18, caso Sania). Pausar no toca Meta ni borra
 * nada: los mensajes siguen entrando y se ven en Conversaciones, pero el bot
 * no responde por ese canal. Reactivar lo deja como estaba, en un clic y sin
 * pasar por el asistente de Meta (que con un número del propio portafolio
 * falla con #1690130 — así quedó Sania horas sin recibir nada).
 */
export async function pausarCanal(id: string): Promise<{ ok: boolean }> {
  try { await api(`/canales/${id}/pausar`, { method: "POST" }); invalidar("canales@"); return { ok: true }; }
  catch { return { ok: false }; }
}

export async function reactivarCanal(id: string): Promise<{ ok: boolean; aviso?: string }> {
  try {
    const r = await api<{ aviso?: string }>(`/canales/${id}/reactivar`, { method: "POST" });
    invalidar("canales@");
    return { ok: true, aviso: r?.aviso };
  } catch { return { ok: false }; }
}

// QUITAR un canal de LeadAI (definitivo). Las conversaciones y leads NO se
// borran, pero lo que llegue después ya no entra: para volver hay que conectar
// de nuevo con la red. `?quitar=1` porque el DELETE sin más ahora PAUSA.
export async function eliminarCanal(id: string): Promise<{ ok: boolean }> {
  try { await api(`/canales/${id}?quitar=1`, { method: "DELETE" }); invalidar("canales@"); return { ok: true }; }
  catch { return { ok: false }; }
}

/**
 * SOLTAR UN NÚMERO DE WHATSAPP (2026-09-15).
 *
 * `eliminarCanal` (DELETE) desconecta el bot pero deja el número REGISTRADO en
 * la API de Meta, y desde ahí no se puede usar en la app de WhatsApp Business
 * ni conectarlo a otra plataforma. Para Instagram o Messenger da igual —se
 * reconectan con un clic—, pero para un número de teléfono es dejarlo
 * atrapado: el dueño cree que lo soltó y no puede usarlo en ningún lado.
 *
 * Liberar además lo desregistra. Volver a conectarlo acá exige verificarlo de
 * nuevo con Meta, y por eso se pregunta antes.
 *
 * `numeroLiberado: false` NO es un error: Meta no deja soltar por API los
 * números de coexistencia (los que viven en la app del celular). El canal se
 * borra igual y `detalle` trae el paso manual — hay que MOSTRARLO.
 */
export async function liberarCanal(id: string): Promise<{ ok: boolean; numeroLiberado: boolean; detalle: string }> {
  try {
    const r = await api<{ numeroLiberado?: boolean; detalle?: string }>(`/canales/${id}/liberar`, { method: "POST" });
    invalidar("canales@");
    return { ok: true, numeroLiberado: r?.numeroLiberado === true, detalle: typeof r?.detalle === "string" ? r.detalle : "" };
  } catch (e) {
    return { ok: false, numeroLiberado: false, detalle: e instanceof Error ? e.message : "No se pudo desconectar." };
  }
}

// ── Comentarios como leads (Fase 1 embudo) ──────────────────────
export interface Comentario {
  id: string;
  canal: string;
  postExterno: string;
  autorNombre: string | null;
  texto: string;
  intencion: string | null; // compra | pregunta | halago | spam | otro
  respondido: boolean;
  respuestaTexto: string | null;
  dmAbierto: boolean;
  esPrueba?: boolean;
  estadoPublico?: "omitido" | "pendiente" | "enviando" | "enviado" | "fallido" | "incierto";
  estadoPrivado?: "omitido" | "pendiente" | "enviando" | "enviado" | "fallido" | "incierto";
  errorPublico?: string | null;
  errorPrivado?: string | null;
  textoDM?: string | null;
  leadId: string | null;
  creadoEn: string;
}

/** Filtros de la lista de comentarios (2026-09-29). Todos opcionales. */
export interface FiltrosComentarios {
  canal?: "instagram" | "messenger";
  intencion?: "compra" | "pregunta" | "halago" | "spam" | "otro" | "sin_clasificar";
  respondido?: "si" | "no";
  /** ISO: solo los de esta fecha en adelante. */
  desde?: string;
  /** ISO: cursor de "ver más" — los anteriores a esta fecha. */
  antesDe?: string;
  antesId?: string;
  limit?: number;
}

export async function listarComentarios(
  tenant?: string,
  filtros: FiltrosComentarios = {},
): Promise<{ items: Comentario[]; hayMas: boolean }> {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(filtros)) if (v !== undefined && v !== "") q.set(k, String(v));
  const qs = q.toString();
  const r = await api<{ items: Comentario[]; hayMas?: boolean }>(`/comentarios${qs ? `?${qs}` : ""}`, { tenant });
  return { items: r.items, hayMas: r.hayMas ?? false };
}

/**
 * Responde un comentario real desde el panel (2026-09-29): sale en Instagram o
 * Facebook debajo del comentario y, si se pide, también por privado.
 */
export async function responderComentario(
  id: string,
  input: { texto: string; privado: boolean; tenant?: string },
): Promise<{ ok: true; comentario: Comentario; publica: boolean; privada: boolean; error?: string } | { ok: false; error: string; comentario?: Comentario }> {
  try {
    const r = await api<{ comentario: Comentario; publica: boolean; privada: boolean; error?: string }>(
      `/comentarios/${encodeURIComponent(id)}/responder`,
      { method: "POST", tenant: input.tenant, body: { texto: input.texto, privado: input.privado } },
    );
    return { ok: true, comentario: r.comentario, publica: r.publica, privada: r.privada, error: r.error };
  } catch (e) {
    const comentario = e instanceof ApiError && e.data && typeof e.data === "object" && "comentario" in e.data
      ? (e.data as { comentario?: Comentario }).comentario : undefined;
    return { ok: false, error: e instanceof Error ? e.message : "No se pudo responder", comentario };
  }
}

// Simula un comentario entrante (para probar el flujo sin Meta conectado).
export async function simularComentario(input: {
  texto: string;
  autorNombre?: string;
  tenant?: string;
}): Promise<{ ok: boolean; intencion?: string; respuesta?: string | null; enviado?: false; destinosPrevistos?: { publica: boolean; privada: boolean }; error?: string }> {
  try {
    // Ids únicos por simulación (evita chocar con el unique de idempotencia).
    const n = `sim-${Math.random().toString(36).slice(2, 10)}`;
    const r = await api<{ intencion: string; respuesta: string | null; enviado: false; destinosPrevistos: { publica: boolean; privada: boolean } }>(
      "/comentarios/simular",
      {
        method: "POST",
        tenant: input.tenant,
        body: {
          canal: "instagram",
          comentarioExterno: n,
          autorExterno: `user-${n}`,
          autorNombre: input.autorNombre,
          texto: input.texto,
        },
      },
    );
    return { ok: true, intencion: r.intencion, respuesta: r.respuesta, enviado: false, destinosPrevistos: r.destinosPrevistos };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "No se pudo simular" };
  }
}

// ── Publicador multi-red (Fase 2 embudo) ────────────────────────
export interface PublicacionDestino {
  id: string;
  canal: string;
  estado: string; // pendiente | publicada | fallida
  error?: string | null; // por qué falló (se muestra en el historial)
  formato?: "post" | "historia"; // 2026-09-25: historias
  /** Id en la red: en TikTok es el publish_id para consultar el estado. */
  postExterno?: string | null;
}
export interface Publicacion {
  id: string;
  texto: string;
  mediaUrls: string[];
  tipoMedia: string;
  estado: string; // borrador | programada | publicando | publicada | fallida
  programadaPara: string | null;
  creadoEn: string;
  destinos: PublicacionDestino[];
}
export interface PlantillaPost {
  titulo: string;
  prompt: string;
  // Texto listo para insertar y completar (sin IA — decisión 2026-08-26).
  ejemplo?: string;
}

// Paginado por cursor: `siguiente` = pasarlo como cursor para la próxima página.
export async function listarPublicaciones(
  tenant?: string, cursor?: string, limit = 10,
): Promise<{ items: Publicacion[]; siguiente: string | null }> {
  const q = `?limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
  return api<{ items: Publicacion[]; siguiente: string | null }>(`/publicaciones${q}`, { tenant });
}

export async function plantillasPost(tenant?: string): Promise<PlantillaPost[]> {
  try {
    const r = await api<{ plantillas: PlantillaPost[] }>("/publicaciones/plantillas", { tenant });
    return r.plantillas;
  } catch {
    return [];
  }
}

export async function sugerirCopyPost(idea: string, tenant?: string): Promise<string> {
  try {
    const r = await api<{ texto: string }>("/publicaciones/sugerir", { method: "POST", body: { idea }, tenant });
    return r.texto;
  } catch {
    return "";
  }
}

export async function subirMediaPost(
  imagen: string,
  tenant?: string,
  /**
   * `false` cuando la imagen va a Meta (2026-09-09): el backend convierte
   * TODA imagen a WebP para que la carta cargue liviana, y Meta rechaza WebP
   * en los encabezados de plantilla. Sin esto, una foto JPG salía WebP y la
   * plantilla fallaba con "Invalid parameter" — eligiera el formato que
   * eligiera el dueño.
   */
  comprimir?: boolean,
): Promise<{ ok: boolean; url?: string; tipoMedia?: string; error?: string }> {
  try {
    const r = await api<{ url: string; tipoMedia?: string }>("/publicaciones/media", {
      method: "POST",
      body: comprimir === false ? { imagen, comprimir: false } : { imagen },
      tenant,
    });
    return { ok: true, url: r.url, tipoMedia: r.tipoMedia };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "No se pudo subir" };
  }
}

/**
 * Lo que la cuenta de TikTok conectada permite elegir (2026-09-20).
 *
 * TikTok exige que la privacidad la elija una persona y que las interacciones
 * que la cuenta no admite se muestren deshabilitadas. Solo TikTok sabe eso,
 * cuenta por cuenta, asi que el compositor lo pregunta al marcar TikTok.
 */
/**
 * Cuentas publicitarias de TikTok conectadas a este negocio (2026-09-21).
 *
 * Es OTRA integracion que el canal de publicar: esta es la Marketing API, y
 * sirve para que los leads de los formularios de anuncios de TikTok caigan
 * solos en el panel en vez de quedarse en TikTok Ads Manager.
 */
export interface CuentaTikTokAds {
  id: string;
  advertiserId: string;
  nombre: string | null;
  creadoEn: string;
}

export async function listarTiktokAds(
  tenant?: string,
): Promise<{ configurado: boolean; cuentas: CuentaTikTokAds[] }> {
  try {
    return await api<{ configurado: boolean; cuentas: CuentaTikTokAds[] }>(
      '/canales/tiktok-ads', { tenant },
    );
  } catch {
    return { configurado: false, cuentas: [] };
  }
}

export async function urlTiktokAds(tenant?: string): Promise<string | null> {
  try {
    const r = await api<{ url: string | null }>('/canales/tiktok-ads/url', { tenant });
    return r.url ?? null;
  } catch {
    return null;
  }
}

export async function desconectarTiktokAds(
  advertiserId: string, tenant?: string,
): Promise<{ ok: boolean }> {
  try {
    return await api<{ ok: boolean }>(
      `/canales/tiktok-ads/${encodeURIComponent(advertiserId)}`,
      { method: 'DELETE', tenant },
    );
  } catch {
    return { ok: false };
  }
}

export interface OpcionesTikTok {
  conectado: boolean;
  usuario?: string | null;
  apodo?: string | null;
  fotoPerfil?: string | null;
  privacidades?: string[];
  comentarioDesactivado?: boolean;
  duetoDesactivado?: boolean;
  stitchDesactivado?: boolean;
  duracionMaxSeg?: number | null;
  /** `false` = TikTok dice que la cuenta no puede publicar ahora (tope diario, bloqueo). */
  puedePublicar?: boolean;
  motivoNoPuede?: string;
}

export async function opcionesTikTok(tenant?: string): Promise<OpcionesTikTok> {
  try {
    return await api<OpcionesTikTok>('/publicaciones/tiktok/opciones', { tenant });
  } catch {
    return { conectado: false };
  }
}

export interface AjustesTikTok {
  privacidad: string;
  desactivarComentario?: boolean;
  desactivarDueto?: boolean;
  desactivarStitch?: boolean;
  /** Contenido comercial (2026-09-25): promociona tu propio negocio. */
  marcaPropia?: boolean;
  /** Contenido comercial: promociona a un tercero (colaboración pagada). */
  contenidoDeMarca?: boolean;
  /** TikTok le pone su etiqueta de "generado por IA" (2026-12-29). */
  hechoConIA?: boolean;
}

/** YOUTUBE (2026-12-29): el mismo video, como Short. */
export type PrivacidadYouTube = "public" | "unlisted" | "private";
export interface AjustesYouTube {
  titulo: string;
  privacidad: PrivacidadYouTube;
  paraNinos: boolean;
  hechoConIA?: boolean;
}

/** Nombre del canal conectado; `null` si no se pudo saber. */
export async function canalYouTube(tenant?: string): Promise<string | null> {
  try { return (await api<{ canal?: string | null }>("/publicaciones/youtube/opciones", { tenant })).canal ?? null; }
  catch { return null; }
}

/** Responde igual que TikTok: procesando, publicado o fallido con su motivo. */
export async function estadoYouTube(videoId: string, tenant?: string): Promise<EstadoTikTok | null> {
  try { return await api<EstadoTikTok>(`/publicaciones/youtube/estado/${encodeURIComponent(videoId)}`, { tenant }); }
  catch { return null; }
}

/** En qué va un video mandado a TikTok (tarda unos minutos en procesarse). */
export type EstadoTikTok =
  | { estado: "procesando" }
  | { estado: "publicado" }
  | { estado: "fallido"; motivo: string };

export async function estadoTikTok(publishId: string, tenant?: string): Promise<EstadoTikTok | null> {
  try {
    return await api<EstadoTikTok>(`/publicaciones/tiktok/estado/${encodeURIComponent(publishId)}`, { tenant });
  } catch {
    return null;
  }
}

export async function crearPublicacion(input: {
  texto: string;
  mediaUrls?: string[];
  tipoMedia?: string;
  canales: string[];
  programadaPara?: string;
  ajustesTikTok?: AjustesTikTok;
  ajustesYouTube?: AjustesYouTube;
  /** Post/Reel, historia o los dos (2026-09-25). Sin él, post como siempre. */
  formato?: "post" | "historia" | "ambos";
  /** Link opcional (2026-10-01): Facebook lo muestra con vista previa; en Instagram y TikTok va al final del texto. */
  link?: string;
}, tenant?: string): Promise<{ ok: boolean; error?: string; publicacion?: Publicacion | null }> {
  try {
    const r = await api<{ publicacion?: Publicacion | null }>("/publicaciones", { method: "POST", body: input, tenant });
    return { ok: true, publicacion: r?.publicacion ?? null };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "No se pudo crear" };
  }
}

// Borra una publicación del historial (el post ya publicado en la red no se toca).
export async function borrarPublicacion(id: string, tenant?: string): Promise<{ ok: boolean }> {
  try { await api(`/publicaciones/${id}`, { method: "DELETE", tenant }); return { ok: true }; }
  catch { return { ok: false }; }
}

// ── Placas NFC de reseñas (2026-08-26) ──────────────────────────
export interface NegocioGooglePlaca {
  placeId: string;
  nombre: string;
  direccion: string;
}

export interface PlacaMia {
  uid: string;
  placeId: string | null;
  reviewUrl: string | null;
  estado: string; // libre | activa | bloqueada
  escaneos: number;
  activadaEn: string | null;
  porMes: Record<string, number>; // "2026-08" → escaneos
  // Radar de reseñas: foto al activar (base) y la última semanal (ultimo).
  resenas: {
    base: { rating: number | null; total: number; fecha: string };
    ultimo: { rating: number | null; total: number; fecha: string };
    ganadas: number;
  } | null;
}

// Negocios de Google para elegir al activar: por GPS (lat/lng) o texto (q).
export async function negociosParaPlaca(
  params: { lat?: number; lng?: number; q?: string }, tenant?: string,
): Promise<NegocioGooglePlaca[]> {
  const qs = new URLSearchParams();
  if (params.q) qs.set("q", params.q);
  if (params.lat != null && params.lng != null) {
    qs.set("lat", String(params.lat));
    qs.set("lng", String(params.lng));
  }
  try {
    const r = await api<{ negocios: NegocioGooglePlaca[] }>(`/placas/cercanos?${qs}`, { tenant });
    return r.negocios;
  } catch { return []; }
}

/** Lo que la pantalla de activación sabe de una placa (2026-11-04). */
export interface EstadoPlaca {
  estado: "libre" | "demo" | "activa" | "bloqueada" | "desconocida";
  marca: string | null;
  tipo: string | null;
  /** La cuenta puede hacer demostraciones (vendedor de placas o super admin). */
  puedeVender: boolean;
  /** La demo en curso, solo para quien la hace. */
  demo?: { negocio: string | null; placeId: string | null; desde: string | null; link: string };
  /** El dueño llegó con el enlace del vendedor: el negocio ya viene elegido. */
  reclamo?: { negocio: string | null; placeId: string };
}

export async function estadoPlaca(uid: string, codigo?: string): Promise<EstadoPlaca | null> {
  const qs = codigo ? `?c=${encodeURIComponent(codigo)}` : "";
  try { return await api<EstadoPlaca>(`/placas/${uid}/estado${qs}`, { conEmpresa: false }); }
  catch { return null; }
}

/** El vendedor muestra la placa con el negocio del cliente (sin PIN). */
export async function iniciarDemoPlaca(
  uid: string, input: { placeId: string; negocio: string },
): Promise<{ ok: boolean; link?: string; reviewUrl?: string; error?: string }> {
  try {
    const r = await api<{ link: string; reviewUrl: string }>(`/placas/${uid}/demo`, {
      method: "POST", body: input, conEmpresa: false, conCookies: true,
    });
    return { ok: true, link: r.link, reviewUrl: r.reviewUrl };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "No se pudo iniciar la demostración" };
  }
}

export async function terminarDemoPlaca(uid: string): Promise<{ ok: boolean; error?: string }> {
  try {
    await api(`/placas/${uid}/terminar-demo`, { method: "POST", body: {}, conEmpresa: false });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "No se pudo terminar la demostración" };
  }
}

export async function activarPlaca(
  // `pin` del empaque, o `codigo` del enlace del vendedor (placa en demo).
  input: { uid: string; pin?: string; codigo?: string; placeId: string }, tenant?: string,
): Promise<{ ok: boolean; reviewUrl?: string; marca?: string | null; error?: string }> {
  try {
    const r = await api<{ reviewUrl: string; marca?: string | null }>("/placas/activar", {
      method: "POST", body: input, tenant, conCookies: true,
    });
    return { ok: true, reviewUrl: r.reviewUrl, marca: r.marca ?? null };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "No se pudo activar" };
  }
}

// ── Placas: operación del super admin (alta de lote, PINs) ──────
export interface PlacaAdmin {
  uid: string;
  estado: string;
  tipo?: string; // resenas | cobro | fidelidad | carta | acceso
  lote: string | null;
  marca: string | null;
  escaneos: number;
  activadaEn: string | null;
  creadoEn: string;
  tenant: { nombre: string } | null;
  // Demostración y venta (2026-11-04)
  demoNegocio?: string | null;
  demoDesde?: string | null;
  vendidaEn?: string | null;
  demoPor?: { nombre: string | null; email: string } | null;
  vendidaPor?: { nombre: string | null; email: string } | null;
}

/** Quien vende placas y cuánto (base de la comisión). */
export interface VendedorPlacas {
  id: string;
  nombre: string | null;
  email: string;
  vendedorPlacas: boolean;
  vendidasTotal: number;
  vendidasMes: number;
  demosEnCurso: number;
}

export async function adminMarcarVendedorPlacas(email: string, activo: boolean): Promise<{ ok: boolean; error?: string }> {
  try {
    await api("/admin/placas/vendedores", { method: "PUT", body: { email, activo }, conEmpresa: false });
    return { ok: true };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : "No se pudo" }; }
}

// Torre de control Norac (super admin): MRR real, cuentas, placas por marca
// y conexiones del ecosistema.
export interface ResumenNorac {
  mrr: {
    centavos: number;
    suscripciones: number;
    enGracia: number;
    porPlan: Record<string, { cuentas: number; centavos: number }>;
  };
  cuentas: { total: number; nuevas30d: number; porPlan: Record<string, number> };
  placas: Record<string, {
    total: number; activas: number; libres: number; bloqueadas: number;
    activadas30d: number; escaneos30d: number;
  }>;
  ecosistema: { conSania: number; conFitcore: number };
}

export async function adminResumenNorac(): Promise<ResumenNorac | null> {
  try { return await api("/admin/norac", { conEmpresa: false }); }
  catch { return null; }
}

// Gastos de Norac (super admin, 2026-12-01): cada gasto en SU moneda, sin
// tipo de cambio; los totales vienen por moneda en céntimos.
export type MonedaGasto = "PEN" | "USD";
export type PorMoneda = Partial<Record<MonedaGasto, number>>;
export interface GastoNorac {
  id: string;
  mes: string;
  fecha: string | null;
  proveedor: string;
  concepto: string;
  categoria: string;
  producto: string;
  moneda: MonedaGasto;
  montoCentavos: number;
  origen: string;
  estado: string;
  fijo: boolean;
  refExterna: string | null;
  nota: string | null;
}
export type GastoNoracEntrada = Omit<GastoNorac, "id" | "refExterna">;
export interface ResumenGastosNorac {
  mes: string;
  meses: string[];
  gastos: GastoNorac[];
  total: PorMoneda;
  porCategoria: Record<string, PorMoneda>;
  porProducto: Record<string, PorMoneda>;
  /** Solo anuncios, por lo que anuncian. */
  publicidad: Record<string, PorMoneda>;
  mesAnterior: { mes: string; total: PorMoneda };
  porConfirmar: number;
}

export async function adminGastosNorac(mes?: string): Promise<ResumenGastosNorac | null> {
  try { return await api(`/admin/norac/gastos${mes ? `?mes=${encodeURIComponent(mes)}` : ""}`, { conEmpresa: false }); }
  catch { return null; }
}

export async function adminCrearGastoNorac(g: GastoNoracEntrada): Promise<GastoNorac> {
  return api("/admin/norac/gastos", { method: "POST", body: g, conEmpresa: false });
}

export async function adminEditarGastoNorac(id: string, cambios: Partial<GastoNoracEntrada>): Promise<GastoNorac> {
  return api(`/admin/norac/gastos/${encodeURIComponent(id)}`, { method: "PATCH", body: cambios, conEmpresa: false });
}

export async function adminBorrarGastoNorac(id: string): Promise<void> {
  await api(`/admin/norac/gastos/${encodeURIComponent(id)}`, { method: "DELETE", conEmpresa: false });
}

export async function adminCopiarFijosNorac(mes: string): Promise<{ copiados: number }> {
  return api("/admin/norac/gastos/copiar-fijos", { method: "POST", body: { mes }, conEmpresa: false });
}

// Balance de Norac (super admin, 2027-01-01): lo que entró, lo que falta
// cobrar, lo gastado y lo que queda en el mes. Sania y LeadAI llegan solos.
export interface IngresoNorac {
  /** null = viene de un sistema: no se edita desde el panel. */
  id: string | null;
  mes: string;
  fecha: string | null;
  cliente: string;
  concepto: string;
  producto: string;
  moneda: MonedaGasto;
  montoCentavos: number;
  estado: "cobrado" | "por_cobrar";
  estimado: boolean;
  fijo: boolean;
  nota: string | null;
}
export type IngresoNoracEntrada = Omit<IngresoNorac, "id" | "estimado">;
export interface BalanceNorac {
  mes: string;
  meses: string[];
  entro: PorMoneda;
  porCobrar: PorMoneda;
  gastos: PorMoneda;
  queda: PorMoneda;
  quedaSiCobras: PorMoneda;
  porProducto: Record<string, { entro: PorMoneda; porCobrar: PorMoneda; gastos: PorMoneda }>;
  publicidad: Record<string, PorMoneda>;
  ingresos: IngresoNorac[];
  gastosPorConfirmar: number;
  sania: { estado: "al_dia" | "foto" | "sin_datos"; tomadaEn: string | null; sinPagosAnotados: string[] };
}

export async function adminBalanceNorac(mes?: string): Promise<BalanceNorac | null> {
  try { return await api(`/admin/norac/balance${mes ? `?mes=${encodeURIComponent(mes)}` : ""}`, { conEmpresa: false }); }
  catch { return null; }
}

export async function adminCrearIngresoNorac(i: IngresoNoracEntrada): Promise<IngresoNorac> {
  return api("/admin/norac/ingresos", { method: "POST", body: i, conEmpresa: false });
}

export async function adminEditarIngresoNorac(id: string, cambios: Partial<IngresoNoracEntrada>): Promise<IngresoNorac> {
  return api(`/admin/norac/ingresos/${encodeURIComponent(id)}`, { method: "PATCH", body: cambios, conEmpresa: false });
}

export async function adminBorrarIngresoNorac(id: string): Promise<void> {
  await api(`/admin/norac/ingresos/${encodeURIComponent(id)}`, { method: "DELETE", conEmpresa: false });
}

export async function adminCopiarIngresosNorac(mes: string): Promise<{ copiados: number }> {
  return api("/admin/norac/ingresos/copiar-fijos", { method: "POST", body: { mes }, conEmpresa: false });
}

export async function adminResumenPlacas(): Promise<{
  total: number; libres: number; activas: number; bloqueadas: number; enDemo?: number;
  placas: PlacaAdmin[]; vendedores?: VendedorPlacas[];
} | null> {
  try { return await api("/admin/placas", { conEmpresa: false }); }
  catch { return null; }
}

export async function adminAltaLotePlacas(input: {
  uids: string[]; lote?: string; marca?: string;
  tipo?: "resenas" | "cobro" | "fidelidad" | "carta" | "acceso";
}): Promise<{ registradas: { uid: string; pin: string }[]; invalidas: string[]; yaExistian: string[] } | null> {
  try { return await api("/admin/placas/lote", { method: "POST", body: input, conEmpresa: false }); }
  catch { return null; }
}

export async function adminResetPinPlaca(uid: string): Promise<{ ok: boolean; pin?: string; error?: string }> {
  try {
    const r = await api<{ pin: string }>(`/admin/placas/${uid}/reset-pin`, { method: "POST", conEmpresa: false });
    return { ok: true, pin: r.pin };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : "No se pudo" }; }
}

export async function adminLiberarPlaca(uid: string): Promise<{ ok: boolean; pin?: string; error?: string }> {
  try {
    const r = await api<{ pin: string }>(`/admin/placas/${uid}/liberar`, { method: "POST", conEmpresa: false });
    return { ok: true, pin: r.pin };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : "No se pudo" }; }
}

export async function misPlacas(tenant?: string): Promise<PlacaMia[]> {
  try { return (await api<{ placas: PlacaMia[] }>("/placas", { tenant })).placas; }
  catch { return []; }
}

export async function cambiarDestinoPlaca(uid: string, placeId: string, tenant?: string): Promise<{ ok: boolean }> {
  try { await api(`/placas/${uid}`, { method: "PATCH", body: { placeId }, tenant }); return { ok: true }; }
  catch { return { ok: false }; }
}

export async function bajaPlaca(uid: string, tenant?: string): Promise<{ ok: boolean }> {
  try { await api(`/placas/${uid}/baja`, { method: "POST", tenant }); return { ok: true }; }
  catch { return { ok: false }; }
}

// ── Fidelidad (placa de sellos, 2026-09-02) ─────────────────────
export interface ResumenFidelidad {
  config: { modo: "premio" | "paquete"; meta: number; premio?: string };
  totalClientes: number;
  cercaDelPremio: number;
  clientes: { telefono: string; nombre: string | null; sellos: number; ciclos: number; ultimoSelloEn: string | null }[];
  canjesPendientes: { codigo: string; creadoEn: string; cliente: { telefono: string; nombre: string | null } }[];
}

// null = el negocio no tiene fidelidad configurada (la pestaña lo explica).
export async function resumenFidelidad(tenant?: string): Promise<ResumenFidelidad | null> {
  try { return await api("/fidelidad", { tenant }); }
  catch { return null; }
}

export async function canjearCodigoFidelidad(codigo: string, tenant?: string): Promise<{ ok: boolean; error?: string }> {
  try { await api(`/fidelidad/canjes/${encodeURIComponent(codigo)}/canjear`, { method: "POST", tenant }); return { ok: true }; }
  catch (e) { return { ok: false, error: e instanceof Error ? e.message : "No se pudo canjear" }; }
}

// ── Acceso (placa de la puerta, 2026-09-02) ─────────────────────
export interface EventoAcceso {
  telefono: string;
  nombre: string | null;
  tipoPersona: string; // socio | personal | desconocido
  evento: string; // entrada | salida | rechazado
  detalle: string | null;
  creadoEn: string;
}

export async function registroAcceso(tenant?: string): Promise<EventoAcceso[] | null> {
  try { return (await api<{ eventos: EventoAcceso[] }>("/acceso-registro", { tenant })).eventos; }
  catch { return null; }
}

// Admin: asignar una placa registrada a un negocio, por tipo (cobro/fidelidad/carta/acceso).
export async function adminAsignarPlaca(
  uid: string, tipo: "cobro" | "fidelidad" | "carta" | "acceso", tenantId: string,
): Promise<{ ok: boolean; url?: string; error?: string }> {
  try {
    const r = await api<{ url: string }>(`/admin/placas/${uid}/asignar-${tipo}`, {
      method: "POST", body: { tenantId }, conEmpresa: false,
    });
    return { ok: true, url: r.url };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : "No se pudo asignar" }; }
}

// Calcula la comisión sugerida para un monto de venta, según la config del
// negocio. Devuelve null si el negocio no configuró comisión.
export async function calcularComision(monto: number, tenant?: string): Promise<number | null> {
  try {
    const r = await api<{ comision: number | null }>(`/comisiones/calcular?monto=${monto}`, { tenant });
    return r.comision;
  } catch {
    return null;
  }
}

// ── Creador de Ads guiado (Fase 3B) ─────────────────────────────
export interface ObjetivoAd {
  id: string;
  pregunta: string;
  recomendado?: boolean;
  porque: string;
}
export interface PublicoAd {
  zona?: string;
  edadMin: number;
  edadMax: number;
  intereses: string[];
  nota?: string;
}
export interface RecomPresupuesto {
  diario: number;
  minimoOk: boolean;
  minimoSugeridoDiario: number;
  mensajesEstimados: { min: number; max: number };
  aviso: string;
}
export interface Anuncio {
  id: string;
  objetivo: string;
  campaniaNombre: string;
  texto: string;
  mediaUrl: string | null;
  presupuestoTotal: number;
  dias: number;
  estado: string;
  creadoEn: string;
}

export async function objetivosAd(tenant?: string): Promise<ObjetivoAd[]> {
  try { return (await api<{ objetivos: ObjetivoAd[] }>("/anuncios/objetivos", { tenant })).objetivos; } catch { return []; }
}
export async function publicoSugeridoAd(tenant?: string): Promise<PublicoAd | null> {
  try { return (await api<{ publico: PublicoAd }>("/anuncios/publico-sugerido", { tenant })).publico; } catch { return null; }
}

/** Dónde aparece el anuncio (2026-09-07): Facebook, Instagram, Estados de WhatsApp… */
export interface CanalAd {
  id: string;
  nombre: string;
  porque: string;
  recomendado?: boolean;
  /** El creativo se ve a pantalla completa: conviene imagen vertical. */
  vertical?: boolean;
}
export async function canalesAd(tenant?: string): Promise<CanalAd[]> {
  try { return (await api<{ canales: CanalAd[] }>("/anuncios/canales", { tenant })).canales; } catch { return []; }
}
export async function presupuestoAd(total: number, dias: number, tenant?: string): Promise<RecomPresupuesto | null> {
  try { return await api<RecomPresupuesto>(`/anuncios/presupuesto?total=${total}&dias=${dias}`, { tenant }); } catch { return null; }
}
export async function sugerirTextoAd(idea: string, tenant?: string): Promise<string> {
  try { return (await api<{ texto: string }>("/anuncios/sugerir-texto", { method: "POST", body: { idea }, tenant })).texto; } catch { return ""; }
}
export async function listarAnuncios(tenant?: string): Promise<Anuncio[]> {
  return (await api<{ items: Anuncio[] }>("/anuncios", { tenant })).items;
}
export async function crearAnuncio(input: {
  objetivo: string;
  campaniaNombre: string;
  texto: string;
  mediaUrl?: string;
  publicacionId?: string;
  publico: {
    zona?: string; edadMin?: number; edadMax?: number; intereses?: string[];
    /**
     * PUBLICOS PROPIOS (2026-09-18). `incluir` = solo a esa gente; `excluir` =
     * a esa gente no, aunque entre por edad o zona. Excluir es lo que permite
     * la segunda campaña sin repetirle a quien ya contactaste.
     */
    incluirPublicos?: string[];
    excluirPublicos?: string[];
  };
  presupuestoTotal: number;
  dias: number;
  /** Dónde aparece. Sin valor: 'todos' (Meta reparte y optimiza solo). */
  canal?: string;
}, tenant?: string): Promise<{ ok: boolean; id?: string; error?: string }> {
  try {
    const r = await api<{ anuncio: { id: string } }>("/anuncios", { method: "POST", body: input, tenant });
    return { ok: true, id: r.anuncio?.id };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "No se pudo crear el anuncio" };
  }
}

// Publicación REAL en Meta (Marketing API): crea la campaña completa en la
// cuenta publicitaria del negocio, todo EN PAUSA (el dueño la enciende desde
// su Ads Manager). El backend valida config y traduce los errores de Meta.
export async function publicarAnuncioMeta(
  id: string,
  tenant?: string,
  /**
   * `true` = el anuncio nace ENCENDIDO y empieza a gastar (2026-08-27).
   *
   * Por defecto queda en pausa: el gasto va a la tarjeta del dueño en su
   * cuenta de Meta, así que encenderlo tiene que ser una decisión suya.
   */
  encender = false,
): Promise<{ ok: boolean; aviso?: string; error?: string }> {
  try {
    const r = await api<{ aviso?: string }>(`/anuncios/${id}/publicar`, {
      method: "POST", body: { encender }, tenant,
    });
    return { ok: true, aviso: r.aviso };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "No se pudo publicar el anuncio" };
  }
}

// ── Campañas HSM (envíos masivos de plantillas de WhatsApp) ──
// Los envíos NO consumen la cuota de clientes del plan; el peaje por mensaje
// lo cobra Meta directo al método de pago del negocio (su WABA, su tarjeta).

export interface PlantillaHSM {
  nombre: string;
  estado: string; // APPROVED | PENDING | REJECTED
  categoria: string;
  idioma: string;
  cuerpo: string;
  encabezadoTipo?: string; // '' | IMAGE | VIDEO | DOCUMENT
  /** Archivo de ejemplo con que Meta aprobó el encabezado (URL firmada, vence). */
  encabezadoEjemplo?: string | null;
}
export interface CampaniaHSM {
  id: string;
  nombre: string;
  plantillaNombre: string;
  cuerpoVista: string;
  encabezadoTipo: string;
  encabezadoUrl: string;
  estado: string; // enviando | pausada | completada
  programadaPara: string | null;
  totalDestinatarios: number;
  enviados: number;
  fallidos: number;
  respondieron: number;
  creadoEn: string;
}
export interface CupoCampanias {
  usados: number; tope: number; restante: number; incluido: boolean;
  /** Modelo administrado (2026-08-23): los envíos pasan por LeadAI. */
  administrado?: boolean;
  /** Mensajes recargados (no vencen). */
  saldo?: number;
  /** Mensajes del bono del mes que quedan / lo que regala el plan. */
  bonoMensajes?: number;
  bonoMensajesPlan?: number;
}

/**
 * LO QUE META SABE DE TUS ANUNCIOS (2026-09-17).
 *
 * Todo esto ya lo devuelve el Marketing API en la misma llamada; lo usabamos a
 * medias. Los nombres estan en castellano a proposito: `reach`, `frequency` y
 * `cpm` no le dicen nada a un dueno de restaurante, y este panel existe
 * justamente para que no tenga que entrar al Ads Manager.
 */
export interface AnuncioMetricas {
  adId: string;
  nombre: string;
  campania: string;
  /** El ID de la campaña: para encender/apagar la campaña entera. */
  campaniaId?: string;
  impresiones: number;
  clics: number;
  gastoCentavos: number;
  personas: number;
  frecuencia: number;
  cpmCentavos: number;
  ctr: number;
  interacciones: number;
  clicsAlLink: number;
  /** Lo que el cliente ve: sin esto el nombre del anuncio no le dice nada al dueno. */
  imagen?: string;
  titulo?: string;
  texto?: string;
  estado?: string;
  inicio?: string;
  /** Vacio = corre hasta que lo apaguen. */
  fin?: string;
  presupuestoDiarioCentavos?: number;
  presupuestoTotalCentavos?: number;
  /** A quien se le muestra: lo que el marketero decide y el dueno no ve. */
  publico?: {
    lugares: string;
    edades: string;
    genero: string;
    objetivo: string;
    publicoAutomatico: boolean;
    conjunto: string;
    /**
     * LA SEGMENTACION COMPLETA (2026-09-18, Jonathan: "revisa bien... tambien
     * debes mostrar la segmentacion"). Opcionales porque el backend cachea las
     * metricas una hora y el panel puede leer una lectura anterior al cambio.
     */
    /** Con Advantage+ lo unico fijo es este minimo; el resto son sugerencias. */
    edadMinima?: number;
    /** Intereses, cargos, carreras... por tipo. */
    segmentacion?: Array<{ tipo: string; valores: string[] }>;
    /** Publicos personalizados incluidos. */
    publicos?: string[];
    /** A quien NO se le muestra. */
    excluidos?: string[];
  };
}
export interface MetricasAds {
  actualizadoEn: string;
  cuenta: { impresiones: number; clics: number; gastoCentavos: number };
  campanias: Array<{
    id: string; nombre: string; estado: string;
    impresiones: number; clics: number; gastoCentavos: number;
  }>;
  anuncios: AnuncioMetricas[];
}
export async function metricasAds(tenant?: string, dias = 30): Promise<MetricasAds | null> {
  const r = await api<{ metricas: MetricasAds | null }>(`/anuncios/metricas?dias=${dias}`, { tenant });
  return r.metricas;
}

/**
 * QUE FUNCIONO Y QUE NO (2026-09-17).
 *
 * El ranking sale del historico propio --unica forma de ver tendencia, porque
 * Meta solo devuelve acumulados-- y los desgloses de Meta en vivo.
 */
export interface FilaRanking {
  anuncioId: string;
  nombre: string;
  campania: string;
  gastoCentavos: number;
  impresiones: number;
  personas: number;
  clics: number;
  ctr: number;
  tendencia: 'subiendo' | 'estable' | 'cayendo' | null;
  dias: number;
  /** Cuanta gente ESCRIBIO por este anuncio (2026-09-18). Decide el orden. */
  leads: number;
  /** Lo que costo cada uno. `null` si todavia no trajo ninguno. */
  costoPorLeadCentavos: number | null;
}
export interface Desglose {
  etiqueta: string;
  gastoCentavos: number;
  impresiones: number;
  clics: number;
  ctr: number;
}
export interface RendimientoAds {
  ranking: FilaRanking[];
  desgloses: {
    porHora: Desglose[];
    porEdad: Desglose[];
    porRed: Desglose[];
    porZona: Desglose[];
  } | null;
}
export async function rendimientoAds(
  dias = 30,
  tenant?: string,
): Promise<RendimientoAds | null> {
  return api<RendimientoAds>(`/anuncios/rendimiento?dias=${dias}`, { tenant });
}

/**
 * PUBLICOS PROPIOS EN META (2026-09-17).
 *
 * `revisar` NO sube nada: cuenta y devuelve cuantos quedaron. Existe para que
 * nadie mande datos de contacto de terceros sin ver antes el numero -- de Meta
 * un publico no se puede "desmandar".
 */
export interface RevisionPublico {
  contactos: number;
  descartados: number;
  alcanza: boolean;
  alcanzaParaSimilar: boolean;
  minimo: number;
  minimoSimilar: number;
}

export interface ResultadoPublico {
  ok: boolean;
  publicoId?: string;
  similarId?: string;
  contactos: number;
  descartados: number;
  mensaje: string;
}

export interface PublicoSubido {
  id: string;
  nombre: string;
  tipo: string;
  contactos: number;
  origen: string;
  subidoPor: string;
  estado: string;
  publicoId: string;
  creadoEn: string;
}

export async function revisarPublico(
  telefonos: string[],
  tenant?: string,
): Promise<RevisionPublico> {
  return api<RevisionPublico>("/anuncios/publicos/revisar", {
    method: "POST",
    body: JSON.stringify({ telefonos }),
    tenant,
  });
}

export async function crearPublico(
  datos: { nombre: string; telefonos: string[]; origen: string; conSimilar: boolean },
  tenant?: string,
): Promise<ResultadoPublico> {
  return api<ResultadoPublico>("/anuncios/publicos", {
    method: "POST",
    body: JSON.stringify(datos),
    tenant,
  });
}

/**
 * Retargeting (2026-09-18): crea un público de "gente que visitó la web" desde
 * el pixel. No sube datos de nadie — solo le dice a Meta que arme esa lista.
 */
export async function crearRetargeting(
  datos: { dias: number; nombre?: string },
  tenant?: string,
): Promise<{ ok: boolean; publicoId?: string; error?: string }> {
  try {
    const r = await api<{ ok?: boolean; publicoId?: string }>("/anuncios/publicos/retargeting", {
      method: "POST",
      body: JSON.stringify(datos),
      tenant,
    });
    return { ok: true, publicoId: r.publicoId };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "No se pudo crear el público." };
  }
}

export async function listarPublicos(tenant?: string): Promise<PublicoSubido[]> {
  const r = await api<{ publicos: PublicoSubido[] }>("/anuncios/publicos", { tenant });
  return r.publicos;
}

/**
 * PRENDER Y APAGAR DESDE EL PANEL (2026-09-18). `campaniaPausada` es lo que
 * evita el "ya esta corriendo" falso: un anuncio ACTIVE dentro de una campaña
 * pausada NO se muestra.
 */
export interface ResultadoControlAd {
  ok: boolean;
  estado?: "ACTIVE" | "PAUSED";
  campaniaPausada?: boolean;
}

export async function cambiarEstadoAnuncio(
  anuncioId: string, estado: "ACTIVE" | "PAUSED", tenant?: string,
): Promise<ResultadoControlAd> {
  return api<ResultadoControlAd>(`/anuncios/${anuncioId}/estado`, {
    method: "PATCH", body: JSON.stringify({ estado }), tenant,
  });
}

export async function cambiarEstadoCampania(
  campaniaId: string, estado: "ACTIVE" | "PAUSED", tenant?: string,
): Promise<ResultadoControlAd> {
  return api<ResultadoControlAd>(`/anuncios/campania/${campaniaId}/estado`, {
    method: "PATCH", body: JSON.stringify({ estado }), tenant,
  });
}

export interface PublicoEnMeta {
  id: string;
  nombre: string;
  tipo: string;
  /** A cuánta gente matcheó Meta. `null` mientras procesa. */
  personas: number | null;
  estado: string;
  creadoEn: string | null;
  listo: boolean;
}

/** Los públicos TAL COMO LOS VE META: cuánta gente matcheó y si ya sirven. */
export async function publicosEnMeta(tenant?: string): Promise<PublicoEnMeta[]> {
  const r = await api<{ publicos: PublicoEnMeta[] }>("/anuncios/publicos/meta", { tenant });
  return r.publicos;
}

export async function borrarPublico(publicoId: string, tenant?: string): Promise<{ ok: boolean }> {
  return api<{ ok: boolean }>(`/anuncios/publicos/${publicoId}`, { method: "DELETE", tenant });
}

/**
 * SUMAR A UN PÚBLICO QUE YA EXISTE (2026-09-22, pregunta de Jonathan: "si
 * subo después otro, ¿se reemplazan?"). No se reemplazaban: cada subida
 * creaba uno nuevo. Con esto la segunda tanda se agrega al mismo.
 */
export async function agregarAPublico(
  publicoId: string,
  datos: { nombre: string; telefonos: string[]; origen: string },
  tenant?: string,
): Promise<ResultadoPublico> {
  return api<ResultadoPublico>(`/anuncios/publicos/${publicoId}/agregar`, { method: "POST", body: datos, tenant });
}

/** TUS LEADS COMO PÚBLICO (2026-09-22): los teléfonos ya están en la base. */
export type SegmentoLeads = "no_cerraron" | "ganados" | "todos";

export interface ConteoLeadsPublico {
  contactos: number;
  alcanza: boolean;
  alcanzaParaSimilar: boolean;
  minimo: number;
  minimoSimilar: number;
  nombreSugerido: string;
}

export async function contarLeadsParaPublico(
  segmento: SegmentoLeads, dias: number, tenant?: string,
): Promise<ConteoLeadsPublico | null> {
  return api<ConteoLeadsPublico>(
    `/anuncios/publicos/desde-leads/contar?segmento=${segmento}&dias=${dias}`, { tenant },
  );
}

export async function crearPublicoDesdeLeads(
  datos: { segmento: SegmentoLeads; dias: number; nombre?: string; conSimilar: boolean },
  tenant?: string,
): Promise<ResultadoPublico> {
  return api<ResultadoPublico>("/anuncios/publicos/desde-leads", { method: "POST", body: datos, tenant });
}

export interface PasoEmbudo {
  etiqueta: string;
  cantidad: number;
  porcentaje: number | null;
}

export interface EmbudoAnuncio {
  anuncioId: string;
  nombre: string;
  gastoCentavos: number;
  pasos: PasoEmbudo[];
  problema: "no_toca" | "no_abre" | "no_escribe" | "sano" | null;
  consejo: string;
  costoPorConversacionCentavos: number | null;
}

/**
 * DONDE SE PIERDE LA PLATA DE CADA ANUNCIO (2026-09-17). Cruza el embudo de
 * Meta con nuestros leads: sin esto "25 clics, 3 leads" se lee como un embudo
 * malisimo, cuando la mayoria de esos clics ni llego al WhatsApp.
 */
export async function embudoAnuncios(tenant?: string, dias = 30): Promise<EmbudoAnuncio[]> {
  const r = await api<{ embudos: EmbudoAnuncio[] }>(`/anuncios/embudo?dias=${dias}`, { tenant });
  return r.embudos;
}

export interface FilaOrigenLeads {
  etiqueta: string;
  tipo: "anuncio" | "link" | "manual" | "otro";
  plataforma?: "meta" | "google" | "tiktok";
  adId?: string;
  campania?: string;
  leads: number;
  calientes: number;
  gastoCentavos?: number;
  moneda?: string | null;
  costoPorLeadCentavos?: number;
  /**
   * PARA DISTINGUIR COPIAS DEL MISMO ANUNCIO (2026-10-07, Jonathan: "se repiten
   * algunas cosas con montos distintos"): conjunto y fechas lo vuelven único.
   */
  conjunto?: string;
  desde?: string;
  hasta?: string;
  activo?: boolean;
  impresiones?: number;
  clics?: number;
  conversacionesMeta?: number;
  respondieron?: number;
  demos?: number;
  ventas?: number;
  /** Los leads de la fila (hasta 50): se despliegan al tocarla. */
  detalle?: { id: string; nombre: string | null; nivel: string; estado: string; creadoEn: string; demo: boolean; mensajes: number }[];
}

/**
 * DE DONDE VIENEN LOS LEADS (2026-09-17). Distinto del rendimiento de
 * anuncios: aquel mide clics, este mide gente que efectivamente escribio.
 */
export async function origenDeLeads(
  dias = 30,
  tenant?: string,
): Promise<FilaOrigenLeads[]> {
  const r = await api<{ origenes: FilaOrigenLeads[] }>(
    `/anuncios/origen-leads?dias=${dias}`, { tenant },
  );
  return r.origenes;
}

export type PlataformaAds = "meta" | "google" | "tiktok";

export interface AnuncioReporte {
  adId: string;
  plataforma: PlataformaAds;
  nombre: string;
  campania: string | null;
  conjunto: string | null;
  desde: string | null;
  hasta: string | null;
  activo: boolean;
  gastoCentavos: number;
  impresiones: number;
  clics: number;
  conversacionesMeta: number;
  leads: number;
  respondieron: number;
  interesados: number;
  calientes: number;
  demos: number;
  ventas: number;
  costoPorLeadCentavos: number | null;
  costoPorDemoCentavos: number | null;
  leadIds: string[];
  ingresosCentavos?: number;
  /** Contra la meta de costo (2026-10-07). */
  semaforo?: "verde" | "amarillo" | "rojo" | null;
  /** ¿La gente ya se cansó de verlo? */
  cansancio?: { nivel: "alto" | "medio" | null; ctr7: number | null; ctrPrevio7: number | null; frecuenciaDiaria: number | null; motivo: string | null };
  atencion?: AtencionReporte;
  objeciones?: { clave: string; leads: number }[];
}

export interface AtencionReporte { alEquipo: number; seEnfriaron: number; esperando: number; medianaRespuestaMin: number | null }

export interface LeadReporte {
  id: string;
  nombre: string | null;
  telefono: string | null;
  creadoEn: string;
  resumen: string | null;
  plataforma: PlataformaAds | "directo";
  origen: string;
  adId: string | null;
  campania: string | null;
  conjunto: string | null;
  costoCentavos: number | null;
  nivel: string;
  estado: string;
  etapa: string | null;
  demo: string | null;
  /** La venta REAL: cuándo pagó (2026-10-07). */
  venta?: string | null;
  ventaCentavos?: number | null;
  especialidad: string | null;
  ciudad: string | null;
  mensajesDelCliente: number;
  temas?: string[];
  objeciones?: string[];
  atencion?: { alEquipo: boolean; respuestaMin: number | null; seEnfrio: boolean; esperando: boolean };
}

export interface GrupoReporte { clave: string; leads: number; calientes: number; demos: number; ventas: number }

export interface TotalesMarketing {
  invertidoCentavos: number;
  invertidoMetaCentavos: number;
  invertidoGoogleCentavos: number | null;
  leads: number;
  leadsDeAnuncios: number;
  respondieron: number;
  interesados: number;
  calientes: number;
  demos: number;
  ventas: number;
  ingresosCentavos?: number;
  retorno?: number | null;
  costoPorLeadCentavos: number | null;
  costoPorInteresadoCentavos: number | null;
  costoPorDemoCentavos: number | null;
  costoPorVentaCentavos: number | null;
}

export interface DiaMarketing { fecha: string; gastoCentavos: number; leads: number; calientes: number; demos: number }
export interface TramoMarketing { dias: number; gastoCentavos: number; leads: number; demos: number; costoPorLeadCentavos: number | null }
export interface NotaMarketing { id: string; fecha: string; texto: string; efecto: { antes: TramoMarketing; despues: TramoMarketing } | null }
export interface MetasMarketing { costoLeadCentavos?: number | null; costoDemoCentavos?: number | null }

export interface ReporteMarketing {
  periodo: { desde: string; hasta: string; dias: number };
  moneda: "PEN";
  anterior?: TotalesMarketing | null;
  periodoAnterior?: { desde: string; hasta: string };
  porHora?: { hora: number; leads: number; calientes: number; demos: number }[];
  porDia?: DiaMarketing[];
  notas?: NotaMarketing[];
  atencion?: AtencionReporte;
  temas?: { clave: string; leads: number }[];
  objeciones?: { clave: string; leads: number }[];
  metas?: MetasMarketing;
  reporteSemanalActivo?: boolean;
  totales: TotalesMarketing;
  porPlataforma: (GrupoReporte & { gastoCentavos: number | null; costoPorLeadCentavos: number | null })[];
  anuncios: AnuncioReporte[];
  porEspecialidad: GrupoReporte[];
  porCiudad: GrupoReporte[];
  porDiaSemana: { dia: number; leads: number; calientes: number }[];
  lectura: string[];
  leads: LeadReporte[];
}

/**
 * EL REPORTE DEL MARKETERO (2026-10-07): cada lead con su anuncio, campaña,
 * conjunto y costo; calidad por anuncio y una lectura en frases. Vive bajo
 * /anuncios para que el rol marketing lo pueda pedir.
 */
export async function reporteMarketing(dias = 30, tenant?: string): Promise<ReporteMarketing> {
  return api<ReporteMarketing>(`/anuncios/reporte-marketing?dias=${dias}`, { tenant });
}

/**
 * EL MISMO REPORTE EN EXCEL (2026-10-07, Jonathan: "¿una descarga en Excel
 * más rápido, no?"). Lo arma el servidor como .xlsx de verdad —hojas, montos
 * como número, filtros— en vez de un CSV que Excel abre en una sola columna.
 * Con `fetch` y no un link: la ruta pide sesión.
 */
/** La bitácora del marketero (2026-10-07). */
export function crearNotaMarketing(fecha: string, texto: string, tenant?: string) {
  return api<{ id: string }>("/anuncios/notas", { method: "POST", body: { fecha, texto }, tenant });
}
export function borrarNotaMarketing(id: string, tenant?: string) {
  return api<{ ok: true }>(`/anuncios/notas/${encodeURIComponent(id)}`, { method: "DELETE", tenant });
}
export function guardarMetasMarketing(metas: MetasMarketing, tenant?: string) {
  return api<MetasMarketing>("/anuncios/metas", { method: "PUT", body: metas, tenant });
}
export function activarReporteSemanal(activo: boolean, tenant?: string) {
  return api<{ activo: boolean }>("/anuncios/reporte-semanal", { method: "PUT", body: { activo }, tenant });
}
/** Público de Meta con los leads filtrados en el reporte (solo dueño/admin). */
export function crearPublicoConLeads(leadIds: string[], nombre: string, conSimilar: boolean, tenant?: string) {
  return api<{ ok: boolean; mensaje?: string; contactos?: number }>("/anuncios/publicos/desde-ids", {
    method: "POST", body: { leadIds, nombre, conSimilar }, tenant,
  });
}
/** La venta REAL: el cliente pagó (2026-10-07). `centavos` opcional. */
// `tenant` (2026-10-09): "Pagó" ahora está en el popup de Seguimiento, que
// muestra leads de cualquier negocio; sin el negocio del lead, el PUT iba a la
// empresa activa y respondía 404.
export async function marcarVentaLead(leadId: string, centavos: number | null, fecha?: string, tenant?: string) {
  const r = await api<{ ventaEn: string; ventaCentavos: number | null }>(`/leads/${encodeURIComponent(leadId)}/venta`, {
    method: "PUT", body: { centavos, ...(fecha ? { fecha } : {}) }, tenant,
  });
  invalidar(prefijoHistorial(leadId));
  return r;
}
export async function quitarVentaLead(leadId: string, tenant?: string) {
  const r = await api<{ ok: true }>(`/leads/${encodeURIComponent(leadId)}/venta`, { method: "DELETE", tenant });
  invalidar(prefijoHistorial(leadId));
  return r;
}

export async function descargarReporteMarketingExcel(dias = 30, tenant?: string): Promise<boolean> {
  const sesion = leerSesion();
  const empresa = tenant ?? leerEmpresaActiva();
  try {
    const res = await fetch(`${API_URL}/anuncios/reporte-marketing/excel?dias=${dias}`, {
      headers: {
        ...(sesion?.token ? { Authorization: `Bearer ${sesion.token}` } : {}),
        ...(empresa ? { "X-Tenant-Id": empresa } : {}),
      },
    });
    if (!res.ok) return false;
    const nombre = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? `reporte-marketing-${dias}-dias.xlsx`;
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = nombre;
    a.click();
    URL.revokeObjectURL(url);
    return true;
  } catch {
    return false;
  }
}

export interface EstadoAnuncios {
  conectada: boolean;
  paginaLista: boolean;
}

/**
 * ¿HAY CUENTA DE ANUNCIOS? (2026-09-18). Verificado: 34 de 36 negocios NO la
 * tienen, y sin este dato todos veian cinco pestañas vacias sin saber por que.
 */
export async function estadoAnuncios(tenant?: string): Promise<EstadoAnuncios | null> {
  try { return await api<EstadoAnuncios>("/anuncios/estado", { tenant }); } catch { return null; }
}

// ── CONECTAR LA CUENTA DE ANUNCIOS DE META (2026-09-29) ──
export interface CuentaAdsMeta { id: string; nombre: string; moneda?: string; activa: boolean }
export interface PaginaAdsMeta { id: string; nombre: string }

/** La URL del login de Meta para autorizar la cuenta publicitaria. */
export async function urlConexionAdsMeta(tenant?: string): Promise<string | null> {
  try { return (await api<{ url: string }>("/anuncios/meta/url", { tenant })).url; } catch { return null; }
}

/** Lo que el dueño autorizó en Meta y falta elegir. `null` = todavía no volvió. */
export async function opcionesAdsMeta(
  tenant?: string,
): Promise<{ cuentas: CuentaAdsMeta[]; paginas: PaginaAdsMeta[] } | null> {
  try {
    return (await api<{ opciones: { cuentas: CuentaAdsMeta[]; paginas: PaginaAdsMeta[] } | null }>(
      "/anuncios/meta/opciones", { tenant },
    )).opciones;
  } catch { return null; }
}

export async function conectarAdsMeta(
  cuentaId: string, paginaId: string, tenant?: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await api("/anuncios/meta/conectar", { method: "POST", tenant, body: { cuentaId, paginaId } });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "No se pudo conectar la cuenta" };
  }
}

export interface BolsaAnuncios {
  bonoCentavos: number;
  bonoPlanCentavos: number;
  saldoCentavos: number;
  disponiblesCentavos: number;
  periodo: string;
}

export async function bolsaAnuncios(tenant?: string): Promise<BolsaAnuncios | null> {
  try { return await api<BolsaAnuncios>("/anuncios/bolsa", { tenant }); } catch { return null; }
}

export async function listarPlantillasHSM(tenant?: string): Promise<{ ok: boolean; plantillas: PlantillaHSM[]; error?: string }> {
  try {
    const r = await api<{ plantillas: PlantillaHSM[] }>("/campanias/plantillas", { tenant });
    return { ok: true, plantillas: r.plantillas };
  } catch (e) {
    return { ok: false, plantillas: [], error: e instanceof Error ? e.message : "No se pudieron leer las plantillas" };
  }
}

export async function crearPlantillaHSM(input: {
  nombre: string;
  categoria: "MARKETING" | "UTILITY";
  cuerpo: string;
  encabezado?: { tipo: "IMAGE" | "VIDEO" | "DOCUMENT"; url: string };
}, tenant?: string): Promise<{ ok: boolean; aviso?: string; error?: string }> {
  try {
    const r = await api<{ aviso?: string }>("/campanias/plantillas", { method: "POST", body: input, tenant });
    return { ok: true, aviso: r.aviso };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "No se pudo crear la plantilla" };
  }
}

export async function eliminarPlantillaHSM(nombre: string, tenant?: string): Promise<{ ok: boolean; error?: string }> {
  try {
    await api(`/campanias/plantillas/${encodeURIComponent(nombre)}`, { method: "DELETE", tenant });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "No se pudo borrar la plantilla" };
  }
}

export async function cupoCampanias(tenant?: string): Promise<CupoCampanias | null> {
  try { return await api<CupoCampanias>("/campanias/cupo", { tenant }); } catch { return null; }
}

/**
 * ¿La cuenta de WhatsApp del negocio ya tiene tarjeta registrada en Meta?
 *
 * EL NOMBRE DEL CAMPO IMPORTA (2026-08-24): esto leía `tienePago`, que el
 * backend NUNCA devolvió —manda `tieneMetodoPago`—, así que era siempre
 * `undefined` y el aviso "registrá tu tarjeta" se le habría mostrado a TODOS,
 * incluso a quien ya la tenía. Estaba tapado tras el flag de mensajería
 * administrada, así que nadie lo vio.
 *
 * `tieneMetodoPago` puede ser `null`: no se pudo determinar (Meta no
 * respondió, o la WABA no está conectada). Se distingue de `false` a
 * propósito — ver quién consume esto.
 */
export interface EstadoPagoCampanias {
  conectado: boolean;
  tieneMetodoPago: boolean | null;
  urlPagos: string;
}

export async function estadoPagoCampanias(tenant?: string): Promise<EstadoPagoCampanias | null> {
  try { return await api<EstadoPagoCampanias>("/campanias/estado-pago", { tenant }); } catch { return null; }
}

/**
 * LANZA SI FALLA (2026-10-09). Antes devolvía `[]` ante cualquier error, y la
 * pantalla decía "Todavía no lanzaste campañas" a quien sí tenía: el error se
 * leía como que sus envíos habían desaparecido.
 */
export async function listarCampanias(tenant?: string): Promise<CampaniaHSM[]> {
  return (await api<{ items: CampaniaHSM[] }>("/campanias", { tenant })).items;
}

export async function crearCampaniaHSM(input: {
  nombre: string;
  plantillaNombre: string;
  cuerpoVista?: string;
  encabezado?: { tipo: "IMAGE" | "VIDEO" | "DOCUMENT"; url: string };
  programadaPara?: string;
  contactos: { telefono: string; nombre?: string }[];
}, tenant?: string): Promise<{ ok: boolean; error?: string }> {
  try {
    await api("/campanias", { method: "POST", body: input, tenant });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "No se pudo crear la campaña" };
  }
}

/**
 * QUIÉNES RESPONDIERON (O FALLARON) UNA CAMPAÑA (2026-10-09). La tarjeta
 * decía "12 respondieron" y no había forma de ver quiénes. `GET
 * /campanias/:id/envios?estado=` los trae con su lead.
 *
 * Devuelve `null` si el backend responde 404: o la campaña no existe, o el
 * backend todavía no tiene esta ruta (se publicó la web antes). La tarjeta
 * entonces muestra el conteo como siempre, sin un link roto.
 */
export interface EnvioCampania {
  leadId: string;
  nombre: string | null;
  contacto: string | null;
  estado: string;
  error: string | null;
  enviadoEn: string | null;
}
export async function listarEnviosCampania(
  id: string,
  estado: "respondio" | "fallido",
  opciones: { tenant?: string; cursor?: string | null; limite?: number } = {},
): Promise<{ envios: EnvioCampania[]; siguienteCursor: string | null } | null> {
  const qs = new URLSearchParams({ estado, limit: String(opciones.limite ?? 100) });
  if (opciones.cursor) qs.set("cursor", opciones.cursor);
  try {
    const r = await api<{ envios?: EnvioCampania[]; siguienteCursor?: string | null }>(
      `/campanias/${encodeURIComponent(id)}/envios?${qs.toString()}`,
      { tenant: opciones.tenant },
    );
    return { envios: r?.envios ?? [], siguienteCursor: r?.siguienteCursor ?? null };
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

export async function pausarCampania(id: string, reanudar: boolean, tenant?: string): Promise<{ ok: boolean; error?: string }> {
  try {
    await api(`/campanias/${id}/${reanudar ? "reanudar" : "pausar"}`, { method: "POST", tenant });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "No se pudo cambiar el estado" };
  }
}

export { API_URL };

// ── QUÉ POST TRAE GENTE (2026-09-18) ─────────────────────────────────────────
// Los posts recientes de Instagram y de la página de Facebook —publicados
// desde donde sea— con los números de Meta y lo que pasó después en LeadAI.
/** `tiktok` desde 2026-11-18: videos de la cuenta de empresa conectada (LeadAI core/posts-tiktok.ts). */
export type RedPost = "instagram" | "messenger" | "tiktok";

export interface PostConResultados {
  canal: RedPost;
  postExterno: string;
  texto: string;
  imagen?: string;
  url?: string;
  /** imagen | video | reel | carrusel | texto | enlace */
  tipo: string;
  publicadoEn: string;
  reacciones: number;
  /** Comentarios según Meta. */
  comentarios: number;
  /** Facebook siempre; Instagram solo con permiso de insights. */
  compartidos?: number;
  /** `undefined` = sin permiso todavía, NO cero. */
  alcance?: number;
  /** Veces que se vio, con repeticiones (la "Visualizaciones" de Meta). */
  visualizaciones?: number;
  guardados?: number;
  /** Comentarios que entraron por nuestro webhook. */
  comentariosLeidos: number;
  conIntencionCompra: number;
  /** Personas distintas que abrieron conversación desde este post. */
  leads: number;
  leadsCalientes: number;
  ventas: number;
  /** Si salió desde LeadAI. */
  publicacionId?: string;
}

export interface FaltantePosts {
  canal: RedPost;
  motivo: "sin_canal" | "sin_permiso" | "error";
  detalle?: string;
}

export interface MetricasPosts {
  actualizadoEn: string;
  posts: PostConResultados[];
  faltantes: FaltantePosts[];
  alcanceDisponible: boolean;
}

export interface DetallePost {
  post: PostConResultados;
  dias: Array<{
    dia: string; reacciones: number; comentarios: number; compartidos: number;
    alcance: number | null; guardados: number | null;
  }>;
  comentarios: Array<{
    id: string; autorNombre: string | null; texto: string; intencion: string | null;
    respondido: boolean; respuestaTexto: string | null; dmAbierto: boolean; leadId: string | null; creadoEn: string;
  }>;
  leads: Array<{ id: string; nombre: string | null; nivelInteres: string; estado: string }>;
  alcanceDisponible: boolean;
}

export async function metricasPosts(tenant?: string): Promise<MetricasPosts | null> {
  try { return await api<MetricasPosts>("/publicaciones/redes", { tenant }); } catch { return null; }
}

/** Vuelve a leer de Meta ahora (el cron lo hace cada hora). */
export async function refrescarMetricasPosts(tenant?: string): Promise<MetricasPosts | null> {
  try { return await api<MetricasPosts>("/publicaciones/redes/refrescar", { method: "POST", tenant }); } catch { return null; }
}

export async function detallePost(canal: RedPost, postExterno: string, tenant?: string): Promise<DetallePost | null> {
  try {
    return await api<DetallePost>(`/publicaciones/redes/${canal}/${encodeURIComponent(postExterno)}`, { tenant });
  } catch { return null; }
}

// ── MI CALENDARIO Y AGENDA (2026-09-26) ──
// El calendario es de la PERSONA (no de un negocio): sin X-Tenant-Id. "Quién
// atiende" sí es por negocio (empresa activa).
export interface VentanaAgenda { dias: number[]; desde: string; hasta: string }
export interface EstadoCalendario {
  conectado: boolean; correo?: string; estado?: "activa" | "caida"; ventana: VentanaAgenda; disponible: boolean;
}
export interface CitaAgenda {
  id: string; tenantId: string; negocio: string; leadId: string; cliente: string | null;
  inicio: string; fin: string; meetLink: string | null; telefono: string | null; correo: string | null;
  resumen: string | null; estado: string; atiende: string | null;
  /** Id de quien atiende (2026-10-09). Opcional: hasta que el backend lo mande, se filtra por nombre. */
  atiendeId?: string | null;
  /** Cómo le fue a la llamada (2026-10-01); null = sin anotar. */
  resultado?: ResultadoCita | null; notaResultado?: string | null; resultadoEn?: string | null;
}
export type ResultadoCita = "interesado" | "otra_fecha" | "no_contesto" | "no_interesado";
export interface QuienAtiende {
  usuarioId: string | null; fijo: boolean;
  miembros: { usuarioId: string; nombre: string | null; email: string; conCalendario: boolean }[];
}

export function obtenerCalendario(): Promise<EstadoCalendario> {
  return api("/calendario", { conEmpresa: false });
}
/** URL de consentimiento de Google (503 si el backend no tiene Google configurado). */
export async function urlConectarCalendario(): Promise<string> {
  return (await api<{ url: string }>("/calendario/google/conectar", { conEmpresa: false })).url;
}
/**
 * Confirma, con la sesión puesta, la conexión que Google dejó pendiente.
 * Falla con ApiError (404 venció, 403 la inició otra cuenta; el `message` es
 * el del backend) — ver `avisoConfirmacionCalendario` en lib/agenda.ts.
 */
export function confirmarCalendario(pendiente: string): Promise<{ ok: true; correo: string }> {
  return api("/calendario/google/confirmar", { method: "POST", body: { pendiente }, conEmpresa: false });
}
export function guardarVentanaCalendario(v: VentanaAgenda): Promise<{ ok: true }> {
  return api("/calendario/ventana", { method: "PUT", body: v, conEmpresa: false });
}
export function desconectarCalendario(): Promise<{ ok: true }> {
  return api("/calendario", { method: "DELETE", conEmpresa: false });
}
/** Las reuniones de la persona en TODOS sus negocios (rango máx. 92 días). */
export async function listarAgenda(desde: Date, hasta: Date, tenantId?: string): Promise<CitaAgenda[]> {
  const qs = new URLSearchParams({ desde: desde.toISOString(), hasta: hasta.toISOString() });
  if (tenantId) qs.set("tenantId", tenantId);
  return (await api<{ citas: CitaAgenda[] }>(`/agenda?${qs}`, { conEmpresa: false })).citas;
}
/** Anota cómo le fue a la llamada: quien atiende, o el dueño/admin. `null` borra. */
export async function anotarResultadoCita(
  id: string,
  cambio: { resultado: ResultadoCita | null; nota: string | null },
): Promise<CitaAgenda> {
  const cita = (await api<{ cita: CitaAgenda }>(`/agenda/${encodeURIComponent(id)}/resultado`, {
    method: "PATCH", body: cambio, conEmpresa: false,
  })).cita;
  if (cita?.leadId) invalidar(prefijoHistorial(cita.leadId));
  return cita;
}
/**
 * Agenda a mano en MI Google Calendar (p. ej. al reagendar). 409 = choca o
 * sin calendario conectado; el `message` del error es el del backend.
 */
export async function agendarCita(c: {
  tenantId: string; leadId: string; inicio: string; invitarCliente: boolean; desdeCitaId?: string;
}): Promise<CitaAgenda> {
  const cita = (await api<{ cita: CitaAgenda }>("/agenda/citas", { method: "POST", body: c, conEmpresa: false })).cita;
  invalidar(prefijoHistorial(c.leadId));
  return cita;
}
/** Un lead para anexar a una reunión nueva desde la Agenda (2026-10-08). */
export interface LeadParaAgendar {
  id: string; tenantId: string; negocio: string; nombre: string | null;
  /** Solo si el contacto es un número (WhatsApp o lead a mano). */
  telefono: string | null; canal: string;
}
/**
 * Leads de los negocios donde la persona atiende, por nombre o teléfono. Sin
 * texto, los que escribieron hace menos. Con `tenantId`, solo de ese negocio.
 */
export async function buscarLeadsParaAgendar(q: string, tenantId?: string): Promise<LeadParaAgendar[]> {
  const qs = new URLSearchParams();
  if (q.trim()) qs.set("q", q.trim().slice(0, 80));
  if (tenantId) qs.set("tenantId", tenantId);
  return (await api<{ leads: LeadParaAgendar[] }>(`/agenda/leads?${qs}`, { conEmpresa: false })).leads;
}
export function obtenerQuienAtiende(): Promise<QuienAtiende> {
  return api("/agenda/quien-atiende");
}
/** Solo owner/admin; 409 en un negocio exportado (atiende la vendedora, fijo). */
export function guardarQuienAtiende(usuarioId: string): Promise<{ ok: true }> {
  return api("/agenda/quien-atiende", { method: "PUT", body: { usuarioId } });
}

/* ── GOOGLE ADS (2026-10-05) ─────────────────────────────────────────────
   Solo lectura: el dueño conecta su cuenta de Google Ads y ve en Marketing
   gasto, clics, búsquedas y cuántos contactos le trajo Google. */

export interface CuentaGoogleAds { id: string; nombre: string; moneda: string; esAdministrador: boolean }

export interface EstadoGoogleAds {
  disponible: boolean;
  conectado: boolean;
  cuenta: { id: string; idLegible: string; nombre: string; moneda: string } | null;
  correo: string | null;
  opciones: CuentaGoogleAds[] | null;
}

export interface MetricasGoogleAds {
  cuenta: { id: string; idLegible: string; nombre: string; moneda: string };
  periodo: { dias: number; desde: string; hasta: string };
  total: { impresiones: number; clics: number; costo: number; conversiones: number; ctr: number; cpc: number };
  campanias: Array<{
    id: string; nombre: string; estado: string; impresiones: number; clics: number; costo: number; conversiones: number; ctr: number; cpc: number;
    /** 0-100; null mientras Google no tiene datos. Opcional: cachés viejas no lo traen. */
    cuota?: { aparecio: number | null; perdidaPresupuesto: number | null; perdidaRanking: number | null };
  }>;
  busquedas: Array<{ termino: string; impresiones: number; clics: number; costo: number; conversiones: number }>;
  dias: Array<{ fecha: string; costo: number; clics: number; conversiones: number }>;
  // Detalle (backend 2026-10-05). Opcionales: un backend anterior no los manda.
  grupos?: Array<{ nombre: string; estado: string; impresiones: number; clics: number; costo: number; conversiones: number; ctr: number; cpc: number }>;
  palabras?: Array<{ texto: string; concordancia: string; grupo: string; calidad: number | null; impresiones: number; clics: number; costo: number; conversiones: number }>;
  conversionesPorTipo?: Array<{ nombre: string; conversiones: number }>;
  dispositivos?: Array<{ dispositivo: string; impresiones: number; clics: number; costo: number; conversiones: number }>;
  ciudades?: Array<{ ciudad: string; impresiones: number; clics: number; costo: number }>;
  horas?: Array<{ hora: number; impresiones: number; clics: number }>;
  contactos: { total: number; demos: number; costoPorContacto: number | null };
  actualizadoEn: string;
}

export async function estadoGoogleAds(tenant?: string): Promise<EstadoGoogleAds | null> {
  try { return await api<EstadoGoogleAds>("/google-ads/estado", { tenant }); } catch { return null; }
}

export async function urlConexionGoogleAds(tenant?: string): Promise<string | null> {
  try { return (await api<{ url: string }>("/google-ads/url", { tenant })).url; } catch { return null; }
}

export async function conectarGoogleAds(
  customerId: string, tenant?: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await api("/google-ads/conectar", { method: "POST", tenant, body: { customerId } });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "No se pudo conectar la cuenta" };
  }
}

export async function desconectarGoogleAds(tenant?: string): Promise<boolean> {
  try { await api("/google-ads", { method: "DELETE", tenant }); return true; } catch { return false; }
}

export async function metricasGoogleAds(dias: number, tenant?: string): Promise<MetricasGoogleAds> {
  return api<MetricasGoogleAds>(`/google-ads/metricas?dias=${dias}`, { tenant });
}

/* ── CRM FASE 1 (2026-10-13): "Hoy", historial del lead y próximo paso ──────
   Contratos en el diseño "CRM LeadAI — Fases 1 a 3" (sección 1.3). El backend
   los publica junto con esta web; mientras no existan, cada lectura devuelve
   `null` ante un 404 (la ruta no está) o un 403 (un puesto sin permiso, como
   marketing) y la pantalla simplemente no pinta esa sección. */

export type TipoTarea = "llamar" | "escribir" | "mandar_info" | "reagendar" | "otro";
export type EstadoTarea = "pendiente" | "hecha" | "cancelada";

export interface TareaDto {
  id: string;
  leadId: string;
  tenantId: string;
  tipo: TipoTarea;
  titulo: string | null;
  venceEn: string;
  /** false = "ese día" (sin hora); true = a esa hora exacta. */
  conHora: boolean;
  asignadoA: string | null;
  asignadoNombre: string | null;
  estado: EstadoTarea;
  vencida: boolean;
  hechaEn: string | null;
  creadoEn: string;
}

/**
 * Un renglón del historial del lead. `tipo` es el de `ActividadLead`
 * (apunte, llamada, whatsapp, etapa, asignado, ganado, pago, pago_quitado,
 * reunion_agendada, reunion_resultado, etiquetas, registro, nota_fijada,
 * tarea_creada, tarea_hecha) o uno de los que el servidor junta de otras
 * tablas: `reunion`, `campania`, `comentario`.
 */
export interface ItemHistorial {
  /** 'act_<id>' | 'cita_<id>' | 'camp_<id>' | 'com_<id>' */
  id: string;
  tipo: string;
  fecha: string;
  texto: string | null;
  autor: { id: string; nombre: string | null } | null;
  /**
   * reunion: {citaId, inicio, fin, estado, resultado, notaResultado, meetLink}
   * campania: {campaniaId, nombre, estado} · comentario: {red, texto, permalink?}
   */
  datos: Record<string, unknown> | null;
}

export interface ReunionHoy {
  citaId: string; leadId: string; tenantId: string; negocio: string;
  nombre: string | null; telefono: string | null;
  inicio: string; fin: string; meetLink: string | null;
  estado: string; resultado: string | null;
}

export type TareaHoy = TareaDto & {
  lead: { id: string; nombre: string | null; telefono: string | null; tenantId: string; negocio: string };
};

export interface SinRespuestaHoy {
  leadId: string; tenantId: string; negocio: string;
  nombre: string | null; telefono: string | null; nivelInteres: NivelInteres;
  ultimoEntranteEn: string; esperandoMin: number; ultimoMensaje: string;
}

/** Fase 3. Se llama `OportunidadDia` para no chocar con las de la bolsa (`Oportunidad`). */
export interface OportunidadDia {
  id: string;
  tipo: "no_show" | "caliente_callado" | "ventana_24h" | "promesa"
    | "precio_sin_respuesta" | "reunion_sin_resultado" | "registrado";
  leadId: string; tenantId: string; negocio: string;
  nombre: string | null; telefono: string | null;
  titulo: string; detalle: string;
  prioridad: number;
  accion: "whatsapp" | "llamar" | "agendar" | "resultado";
  citaId?: string;
  /** Cuándo empezó esa cita (ISO): la Agenda la abre en su día. */
  citaInicio?: string;
  venceEn?: string;
}

export interface Hoy {
  reuniones: ReunionHoy[];
  /** Pendientes que vencen hasta el fin de hoy (Lima): atrasadas + de hoy. */
  tareas: TareaHoy[];
  /** El último mensaje es del cliente, hace 10 min a 7 días. Más antiguo primero. */
  sinRespuesta: SinRespuestaHoy[];
  oportunidades: OportunidadDia[];
  generadoEn: string;
}

/** ¿La ruta todavía no existe (404) o este puesto no la puede ver (403)? */
function noDisponible(e: unknown): boolean {
  return e instanceof ApiError && (e.status === 404 || e.status === 403);
}

/**
 * La clave de caché de "Hoy". Inicio, la vista global y la campana piden lo
 * mismo: con la misma clave sale UNA petición y las tres pintan lo mismo.
 */
export function claveHoy(tenantId?: string | null): string {
  return `hoy@${tenantId || "todos"}`;
}

/**
 * GET /hoy: reuniones, próximos pasos y quién espera respuesta. Sin
 * `tenantId`, de TODOS los negocios de la persona (como /bandeja-global).
 * `null` = el backend todavía no lo tiene o este puesto no lo ve.
 */
export async function obtenerHoy(tenantId?: string | null): Promise<Hoy | null> {
  const qs = tenantId ? `?${new URLSearchParams({ tenantId })}` : "";
  try {
    const r = await api<Hoy>(`/hoy${qs}`, { conEmpresa: false });
    return {
      reuniones: r.reuniones ?? [],
      tareas: r.tareas ?? [],
      sinRespuesta: r.sinRespuesta ?? [],
      oportunidades: r.oportunidades ?? [],
      generadoEn: r.generadoEn,
    };
  } catch (e) {
    if (noDisponible(e)) return null;
    throw e;
  }
}

/**
 * La clave de caché del historial de un lead. Las escrituras que el servidor
 * anota en el historial (etapa, nota fijada, pago, reunión…) invalidan por
 * `prefijoHistorial`, sin saber en qué negocio se abrió la ficha.
 */
export function prefijoHistorial(leadId: string): string {
  return `historial:${leadId}@`;
}
export function claveHistorial(leadId: string, tenant?: string | null): string {
  return `${prefijoHistorial(leadId)}${tenant || "-"}`;
}

/** Una página del historial, de lo más nuevo a lo más viejo. `null` = sin historial en este backend. */
export async function historialLead(
  leadId: string,
  opciones: { antesDe?: string; limit?: number } = {},
  tenant?: string,
): Promise<{ items: ItemHistorial[]; hayMas: boolean } | null> {
  const qs = new URLSearchParams();
  if (opciones.antesDe) qs.set("antesDe", opciones.antesDe);
  if (opciones.limit) qs.set("limit", String(Math.min(100, Math.max(1, opciones.limit))));
  const s = qs.toString();
  try {
    const r = await api<{ items: ItemHistorial[]; hayMas: boolean }>(
      `/leads/${encodeURIComponent(leadId)}/historial${s ? `?${s}` : ""}`, { tenant },
    );
    return { items: r.items ?? [], hayMas: !!r.hayMas };
  } catch (e) {
    if (noDisponible(e)) return null;
    throw e;
  }
}

/** Un apunte nuevo en el historial (nunca pisa a otro). Falla con ApiError. */
export async function agregarApunte(leadId: string, texto: string, tenant?: string): Promise<ItemHistorial> {
  const r = await api<{ item: ItemHistorial }>(`/leads/${encodeURIComponent(leadId)}/apuntes`, {
    method: "POST", body: { texto: texto.trim().slice(0, 2000) }, tenant,
  });
  return r.item;
}

/** Deja constancia de que se le llamó o se le escribió (el servidor no duplica en 2 min). */
export async function registrarContacto(
  leadId: string, tipo: "llamada" | "whatsapp", tenant?: string,
): Promise<ItemHistorial> {
  const r = await api<{ item: ItemHistorial }>(`/leads/${encodeURIComponent(leadId)}/contactos`, {
    method: "POST", body: { tipo }, tenant,
  });
  return r.item;
}

/** Las tareas del lead: pendientes primero (por fecha) y las últimas 10 cerradas. */
export async function tareasLead(leadId: string, tenant?: string): Promise<TareaDto[] | null> {
  try {
    return (await api<{ tareas: TareaDto[] }>(`/leads/${encodeURIComponent(leadId)}/tareas`, { tenant })).tareas ?? [];
  } catch (e) {
    if (noDisponible(e)) return null;
    throw e;
  }
}

export interface NuevaTarea {
  tipo: TipoTarea;
  titulo?: string | null;
  venceEn: string;
  conHora?: boolean;
  /** 'yo' (por defecto en el servidor), un usuarioId, o null = sin asignar. */
  asignadoA?: "yo" | string | null;
}

/** Crea el próximo paso de un lead. Falla con ApiError. */
export async function crearTarea(leadId: string, tarea: NuevaTarea, tenant?: string): Promise<TareaDto> {
  const r = await api<{ tarea: TareaDto }>(`/leads/${encodeURIComponent(leadId)}/tareas`, {
    method: "POST", body: tarea, tenant,
  });
  // "Hoy", la campana y el historial cambian: lo guardado ya no es lo de ahora.
  invalidar("hoy@");
  invalidar(prefijoHistorial(leadId));
  return r.tarea;
}

export interface CambiosTarea {
  estado?: EstadoTarea;
  venceEn?: string;
  conHora?: boolean;
  titulo?: string | null;
  asignadoA?: "yo" | string | null;
}

/**
 * Marca hecha, cancela, pospone o corrige una tarea. Con varios negocios,
 * `tenant` es el de la tarea (no la empresa activa). Falla con ApiError.
 */
export async function actualizarTarea(id: string, cambios: CambiosTarea, tenant?: string): Promise<TareaDto> {
  const r = await api<{ tarea: TareaDto }>(`/tareas/${encodeURIComponent(id)}`, {
    method: "PATCH", body: cambios, tenant,
  });
  // "Hoy" NO se invalida acá: quien lo pinta ya lo actualizó en la caché (se
  // ve al instante) y pedirlo de nuevo sería una vuelta al servidor de más.
  if (r.tarea?.leadId) invalidar(prefijoHistorial(r.tarea.leadId));
  return r.tarea;
}

/* ── CRM FASES 2 Y 3 (2026-10-13): etiquetas, etiquetas de la IA y
   oportunidades del día. Mismo criterio que la fase 1: una lectura que el
   backend todavía no tiene (404) o que este puesto no ve (403) devuelve
   `null` y la pantalla no pinta esa parte. */

export interface EtiquetaUso {
  nombre: string;
  /** Cuántos leads la tienen. */
  cuenta: number;
}

export function claveEtiquetas(tenantId?: string | null): string {
  return `etiquetas@${tenantId || "todos"}`;
}

/**
 * GET /etiquetas: las que ya se usan (manuales y de la IA), las más usadas
 * primero. Sin `tenantId`, las de todos los negocios de la persona.
 */
export async function listarEtiquetas(tenantId?: string | null): Promise<EtiquetaUso[] | null> {
  const qs = tenantId ? `?${new URLSearchParams({ tenantId })}` : "";
  try {
    const r = await api<{ etiquetas: EtiquetaUso[] }>(`/etiquetas${qs}`, { conEmpresa: false });
    return (r.etiquetas ?? []).filter((e) => typeof e?.nombre === "string" && e.nombre.trim());
  } catch (e) {
    if (noDisponible(e)) return null;
    throw e;
  }
}

export interface EtiquetasDelLead {
  etiquetas: string[];
  etiquetasIA: string[];
  datosIA: Record<string, unknown> | null;
}

/**
 * FIJAR o DESCARTAR una etiqueta que puso la IA. Fijar la pasa a las del
 * vendedor (400 si ya tiene 10); descartar la saca y la IA no la vuelve a
 * poner. Falla con ApiError (el `message` es el del backend).
 */
export async function etiquetaIA(
  leadId: string, accion: "fijar" | "descartar", etiqueta: string, tenant?: string,
): Promise<EtiquetasDelLead> {
  const r = await api<Partial<EtiquetasDelLead>>(
    `/leads/${encodeURIComponent(leadId)}/etiquetas-ia/${accion}`,
    { method: "POST", body: { etiqueta }, tenant },
  );
  invalidar(prefijoHistorial(leadId));
  invalidar("etiquetas@");
  return { etiquetas: r.etiquetas ?? [], etiquetasIA: r.etiquetasIA ?? [], datosIA: r.datosIA ?? null };
}

/** Descarta una oportunidad del día (por 7 días, solo para esta persona). Falla con ApiError. */
export async function descartarOportunidad(id: string): Promise<void> {
  await api("/oportunidades-dia/descartar", { method: "POST", body: { id }, conEmpresa: false });
}
