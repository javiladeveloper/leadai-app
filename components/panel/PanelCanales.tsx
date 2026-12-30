"use client";

import { useEffect, useRef, useState } from "react";
import {
  listarCanales, obtenerUrlOAuth, actualizarCanal, eliminarCanal, liberarCanal, pausarCanal, reactivarCanal,
  cuentasPendientes, elegirCuenta,
  listarTiktokAds, urlTiktokAds, desconectarTiktokAds, tiposDeCanal,
  type Canal, type TipoCanal, type CuentaPendiente, type CuentaTikTokAds,
} from "@/lib/api";
import { leerSesion, leerEmpresaActiva } from "@/lib/auth";
import { listarSucursales, type Sucursal } from "@/lib/cocina";
import { IconoWhatsApp, IconoInstagram, IconoMessenger, IconoTikTok, IconoYouTube } from "@/components/Iconos";
import ConectarWhatsApp from "@/components/ConectarWhatsApp";
import { esCelular, comoAbrirConexion, buscarPendientesAlVolver } from "@/lib/conectar-canal";

// Metadatos de cada red: ícono, nombre, color de marca y cómo se conecta.
const REDES: {
  tipo: TipoCanal;
  nombre: string;
  Icono: (p: { className?: string }) => React.ReactNode;
  color: string;
  descripcion: string;
  // WhatsApp usa su propio flujo (Embedded Signup); el resto va por OAuth.
  metodo: "whatsapp" | "oauth";
}[] = [
  { tipo: "whatsapp", nombre: "WhatsApp", Icono: IconoWhatsApp, color: "#25D366", descripcion: "Tu número de WhatsApp Business", metodo: "whatsapp" },
  { tipo: "instagram", nombre: "Instagram", Icono: IconoInstagram, color: "#C13584", descripcion: "Mensajes directos de tu cuenta de Instagram", metodo: "oauth" },
  { tipo: "messenger", nombre: "Messenger", Icono: IconoMessenger, color: "#0084FF", descripcion: "Mensajes de tu página de Facebook", metodo: "oauth" },
  { tipo: "tiktok", nombre: "TikTok", Icono: IconoTikTok, color: "#010101", descripcion: "Publica tus videos y promos en tu cuenta", metodo: "oauth" },
  { tipo: "youtube", nombre: "YouTube", Icono: IconoYouTube, color: "#FF0000", descripcion: "Publica tus videos como Shorts en tu canal", metodo: "oauth" },
];

export function PanelCanales() {
  const [canales, setCanales] = useState<Canal[]>([]);
  const [cargando, setCargando] = useState(true);
  const [seleccion, setSeleccion] = useState<TipoCanal>("whatsapp");
  const [conectando, setConectando] = useState(false);
  // Por qué no se pudo abrir la conexión (2026-09-09): antes el botón se
  // apagaba en silencio y el dueño no sabía si tocó mal o si algo falló.
  const [errorConexion, setErrorConexion] = useState("");
  // Se resuelve DESPUÉS de montar: `navigator` no existe en el servidor.
  const [enCelular, setEnCelular] = useState(false);
  useEffect(() => { setEnCelular(esCelular(navigator.userAgent)); }, []);
  // ¿Mandamos al dueño a autorizar en la red? Ref y no estado: se lee dentro
  // de un listener, que cerraría sobre el valor del render en que se creó.
  const fuiAAutorizar = useRef(false);
  /**
   * LOS LOCALES DEL NEGOCIO (2026-08-25). Solo hacen falta si hay más de uno:
   * con un solo local no hay nada que elegir y el selector sería ruido.
   */
  const [locales, setLocales] = useState<Sucursal[]>([]);
  /**
   * LAS QUE AUTORIZÓ Y FALTA ELEGIR (2026-08-27, bug de Jonathan).
   *
   * Meta devuelve todas sus páginas. Con más de una el backend no guarda
   * ninguna —antes las guardaba TODAS y le comían el cupo del plan— y quedan
   * acá para que marque cuál conectar.
   */
  const [pendientes, setPendientes] = useState<CuentaPendiente[]>([]);
  // Distinto del `conectando` de arriba (el que abre el popup de OAuth): este
  // marca CUÁL de las cuentas pendientes se está guardando.
  const [eligiendo, setEligiendo] = useState("");
  const [errorElegir, setErrorElegir] = useState("");
  /**
   * CUENTAS PUBLICITARIAS DE TIKTOK (2026-09-21).
   *
   * Es OTRA integracion que el canal de publicar videos: esta es la Marketing
   * API, y sirve para que los leads de los formularios de anuncios de TikTok
   * caigan solos en el panel en vez de quedarse en TikTok Ads Manager. El
   * backend ya la tenia completa; faltaba el boton.
   */
  const [tiktokAds, setTiktokAds] = useState<CuentaTikTokAds[]>([]);
  const [adsConfigurado, setAdsConfigurado] = useState(false);
  // YouTube solo se ofrece si el servidor lo tiene prendido.
  const [hayYouTube, setHayYouTube] = useState(false);

  async function cargar() {
    setCargando(true);
    const [cs, ls, ads, tipos] = await Promise.all([
      listarCanales(), listarSucursales(), listarTiktokAds(), tiposDeCanal(),
    ]);
    setCanales(cs);
    setHayYouTube(tipos.includes("youtube") || cs.some((c) => c.tipo === "youtube"));
    setLocales(ls);
    setTiktokAds(ads.cuentas);
    setAdsConfigurado(ads.configurado);
    setCargando(false);
  }

  /** Abre el portal de TikTok Ads para autorizar la cuenta publicitaria. */
  async function conectarTiktokAds() {
    const url = await urlTiktokAds();
    if (!url) {
      setErrorConexion(
        "No pudimos abrir la conexion con TikTok Ads. Revisa tu internet y toca de nuevo.",
      );
      return;
    }
    // Mismo criterio que el resto de canales: en el celular por redireccion,
    // en escritorio por popup (ver conectarOAuth).
    if (comoAbrirConexion(enCelular) === "redireccion") {
      fuiAAutorizar.current = true;
      window.location.href = url;
      return;
    }
    const w = 520, h = 720;
    const x = window.screenX + Math.max(0, (window.outerWidth - w) / 2);
    const y = window.screenY + Math.max(0, (window.outerHeight - h) / 2);
    const popup = window.open(url, "conectar-tiktok-ads", `popup=yes,width=${w},height=${h},left=${x},top=${y}`);
    if (!popup) window.open(url, "_blank");
  }

  async function quitarTiktokAds(advertiserId: string) {
    if (!window.confirm("¿Desconectar esta cuenta publicitaria? Los leads que ya entraron se quedan en el panel.")) return;
    await desconectarTiktokAds(advertiserId);
    cargar();
  }

  /** Se revisa después de cada OAuth: si quedaron varias, hay que elegir. */
  async function revisarPendientes(tipo: TipoCanal) {
    setPendientes(await cuentasPendientes(tipo));
  }

  async function conectarElegida(tipo: TipoCanal, cuentaExterna: string) {
    setEligiendo(cuentaExterna);
    setErrorElegir("");
    const r = await elegirCuenta(tipo, cuentaExterna);
    setEligiendo("");
    if (!r.ok) { setErrorElegir(r.error ?? "No se pudo conectar"); return; }
    setPendientes([]);
    await cargar();
  }

  /** A qué local atiende este número. `''` = a toda la cadena. */
  async function asignarLocal(c: Canal, sucursalId: string) {
    await actualizarCanal(c.id, { sucursalId: sucursalId || null });
    await cargar();
  }
  useEffect(() => {
    cargar();
    // Volver por «Volver al panel» es una carga nueva: si quedaron cuentas
    // por elegir, abrir esa red con la lista (ver buscarPendientesAlVolver).
    void buscarPendientesAlVolver(cuentasPendientes).then((r) => {
      if (!r) return;
      setSeleccion(r.tipo);
      setPendientes(r.cuentas);
    });
  }, []);

  // EL POPUP AVISA CUANDO TERMINA (2026-08-26, feedback de Jonathan probando
  // TikTok: la conexión abría otra pestaña y el panel no se enteraba hasta
  // recargar). El callback del backend hace postMessage y se cierra solo; acá
  // se escucha ese mensaje y la lista se refresca al instante.
  useEffect(() => {
    function alMensaje(e: MessageEvent) {
      const d = e.data as { tipo?: string } | null;
      if (d && d.tipo === "canal-oauth") {
        void cargar();
        // Si Meta devolvió varias cuentas, ninguna se guardó: hay que elegir.
        void revisarPendientes(seleccion);
      }
    }
    window.addEventListener("message", alMensaje);
    return () => window.removeEventListener("message", alMensaje);
    // `seleccion`: el popup avisa de la red que se estaba conectando.
  }, [seleccion]);

  /**
   * VOLVER DE LA RED REFRESCA LA LISTA (2026-09-09).
   *
   * El `postMessage` de arriba solo llega desde el popup, que es el camino de
   * escritorio. En el celular la conexión va por REDIRECCIÓN: esta pestaña se
   * fue a Instagram/Messenger/TikTok y volvió, y no hay opener que avise. Sin
   * esto el panel seguiría diciendo "Sin conectar" aunque la conexión haya
   * quedado — el mismo silencio que en la app hizo repetir el flujo entero de
   * WhatsApp creyendo que había fallado.
   *
   * `pageshow` con `persisted` cubre la vuelta desde la caché del navegador
   * (el botón atrás), y `visibilitychange` la vuelta normal a la pestaña.
   */
  useEffect(() => {
    const refrescar = () => {
      // Solo si de verdad lo mandamos a autorizar: sin este guard, cualquier
      // cambio de pestaña dispararía dos requests de gusto.
      if (!fuiAAutorizar.current) return;
      fuiAAutorizar.current = false;
      void cargar();
      void revisarPendientes(seleccion);
    };
    const alVolver = (e: PageTransitionEvent) => { if (e.persisted) refrescar(); };
    const alVerse = () => { if (document.visibilityState === "visible") refrescar(); };
    window.addEventListener("pageshow", alVolver);
    document.addEventListener("visibilitychange", alVerse);
    return () => {
      window.removeEventListener("pageshow", alVolver);
      document.removeEventListener("visibilitychange", alVerse);
    };
  }, [seleccion]);

  // Cuántas cuentas hay conectadas de cada red.
  const cuenta = (tipo: TipoCanal) => canales.filter((c) => c.tipo === tipo).length;

  const red = REDES.find((r) => r.tipo === seleccion)!;
  const redesVisibles = REDES.filter((r) => r.tipo !== "youtube" || hayYouTube);
  const conexiones = canales.filter((c) => c.tipo === seleccion);

  async function conectarOAuth(tipo: TipoCanal) {
    setConectando(true);
    setErrorConexion("");
    const url = await obtenerUrlOAuth(tipo);
    if (!url) {
      // NUNCA CALLADO (2026-09-09). `obtenerUrlOAuth` devuelve null ante
      // cualquier fallo, así que el botón se apagaba y no pasaba nada: el
      // dueño se queda mirando una pantalla que no responde sin saber si
      // tocó mal, si falló la red o si venció su sesión. Es el mismo
      // silencio que hizo repetir el flujo entero en WhatsApp.
      setConectando(false);
      setErrorConexion(
        "No pudimos abrir la conexión. Revisa tu internet y toca de nuevo; " +
          "si vuelve a pasar, vuelve a entrar a tu cuenta.",
      );
      return;
    }

    /**
     * EN EL CELULAR, POR REDIRECCIÓN (2026-09-09).
     *
     * El popup es el camino de escritorio y ahí se queda: tiene
     * `window.opener`, así que el callback avisa por postMessage y la lista
     * se refresca sola. Pero en el teléfono ese mismo popup es el pozo que
     * costó dos noches con WhatsApp — Android lo abre como pestaña suelta o
     * lo mata al saltar de app, y el `code` de la red muere con la página.
     *
     * Acá la MISMA pestaña navega a la red y el code vuelve a nuestro
     * servidor (el `state` va firmado con el tenant): no hay página que
     * pueda morir con él. Al terminar, el callback muestra su pantalla con
     * el botón de vuelta al panel.
     */
    if (comoAbrirConexion(enCelular) === "redireccion") {
      fuiAAutorizar.current = true;
      // El estado NO se apaga: la pestaña se va: dejarlo prendido evita el
      // parpadeo si el navegador tarda en navegar.
      window.location.href = url;
      return;
    }

    setConectando(false);
    // POPUP centrado, no pestaña (2026-08-26): el callback del backend hace
    // postMessage al terminar y se cierra solo — el panel se refresca al
    // instante (listener de arriba). OJO: sin "noopener", a propósito — el
    // popup necesita window.opener para avisarnos. Si el navegador bloquea
    // el popup, cae a pestaña nueva como antes.
    const w = 520, h = 720;
    const x = window.screenX + Math.max(0, (window.outerWidth - w) / 2);
    const y = window.screenY + Math.max(0, (window.outerHeight - h) / 2);
    const popup = window.open(url, "conectar-red", `popup=yes,width=${w},height=${h},left=${x},top=${y}`);
    if (!popup) window.open(url, "_blank");
  }

  // ¿El bot está callado en este canal? `pausadoEn` es lo nuevo; `activo:
  // false` es como quedaban los que se apagaban antes del 18-oct.
  const estaPausado = (c: Canal) => Boolean(c.pausadoEn) || !c.activo;

  /**
   * PAUSAR / REACTIVAR (2026-10-18, caso Sania).
   *
   * Hasta hoy el chip "Activo / Apagado" ponía el canal inactivo, y el
   * servidor DESCARTA lo que llega a un canal inactivo: las horas apagado se
   * perdían. Y "Desconectar" en WhatsApp liberaba el número (desregistro +
   * desuscripción + borrado): Jonathan lo tocó por error y Sania estuvo horas
   * sin recibir nada, porque volver por el asistente de Meta fallaba.
   *
   * Ahora el chip PAUSA: los mensajes siguen entrando y se ven, el bot calla,
   * y reactivar es un clic. Soltar el número de verdad es "Quitar", aparte.
   */
  async function alternar(c: Canal) {
    const nombre = c.nombre || c.cuentaExterna;
    if (estaPausado(c)) {
      const r = await reactivarCanal(c.id);
      cargar();
      if (!r.ok) window.alert("No se pudo reactivar. Intenta de nuevo.");
      else if (r.aviso) window.alert(r.aviso);
      return;
    }
    const seguro = window.confirm(
      `¿Pausar ${nombre}?\n\n` +
        "El bot deja de responder por aquí, pero los mensajes siguen llegando y los ves en " +
        "Conversaciones (puedes contestar tú). Nada se pierde y lo reactivas con un clic.",
    );
    if (!seguro) return;
    const r = await pausarCanal(c.id);
    cargar();
    if (!r.ok) window.alert("No se pudo pausar. Intenta de nuevo.");
  }

  // QUITAR la conexión (definitivo). Los leads y conversaciones quedan, pero
  // lo que llegue después ya no entra a LeadAI. Para dejar de atender un rato
  // está la pausa (el chip), que no pierde nada.
  //
  // WHATSAPP VA POR OTRO CAMINO (2026-09-15). Quitar sin más deja el número
  // REGISTRADO en la API de Meta: desde ahí el dueño no puede usarlo en su app
  // de WhatsApp Business ni llevarlo a otra plataforma. Liberar además lo
  // desregistra.
  async function desconectar(c: Canal) {
    if (c.tipo === "whatsapp") return desconectarWhatsApp(c);
    const seguro = window.confirm(
      c.tipo === "youtube"
        ? `¿Quitar ${c.nombre || c.cuentaExterna} de LeadAI?\n\n` +
          "Ya no podrás publicar videos en este canal desde aquí. Los que ya publicaste se quedan en YouTube."
        : `¿Quitar ${c.nombre || c.cuentaExterna} de LeadAI?\n\n` +
        "Los mensajes que lleguen después ya NO entrarán a LeadAI. Tus conversaciones y leads " +
        "NO se borran. Para volver hay que conectarla otra vez.\n\n" +
        "Si solo quieres que el bot deje de responder un rato, mejor usa \"Pausar\": no se pierde nada.",
    );
    if (!seguro) return;
    await eliminarCanal(c.id);
    cargar();
  }

  async function desconectarWhatsApp(c: Canal) {
    const compartidos = (c.compartirCon?.length ?? 0) + 1;
    const seguro = window.confirm(
      `¿Quitar ${c.nombre || c.cuentaExterna} de LeadAI y soltar el número?\n\n` +
        "Esto es para cuando el número se va de LeadAI (a tu app de WhatsApp Business o a " +
        "otra plataforma). Desde ese momento los mensajes NO llegan a LeadAI, y volver a " +
        "conectarlo aquí exige pasar otra vez por Meta.\n\n" +
        (compartidos > 1
          ? `OJO: este número atiende ${compartidos} negocios. Todos dejan de recibir mensajes.\n\n`
          : "") +
        "Si solo quieres que el bot deje de responder un rato, usa \"Pausar\": los mensajes " +
        "siguen llegando y lo reactivas con un clic.",
    );
    if (!seguro) return;
    // Segunda confirmación: es la acción que dejó a Sania sin mensajes.
    if (!window.confirm("Último paso: ¿seguro que quitas el número de LeadAI?")) return;
    const r = await liberarCanal(c.id);
    cargar();
    // El detalle se MUESTRA. Meta no deja soltar por API los números de
    // coexistencia (los que viven en la app del celular): ahí el bot queda
    // desconectado igual, pero al dueño le falta un paso a mano y necesita
    // saber cuál. Decirle "listo" sin más lo deja creyendo que el número ya
    // es suyo cuando todavía no lo es.
    if (!r.ok) {
      window.alert(r.detalle || "No se pudo desconectar. Intenta de nuevo.");
    } else if (!r.numeroLiberado) {
      window.alert(
        "El bot ya no responde por ese número.\n\n" +
          "Para soltarlo del todo en Meta falta un paso a mano:\n\n" +
          (r.detalle || "Escríbenos y lo vemos contigo."),
      );
    }
  }

  return (
    // Redes ARRIBA en grilla y el detalle a todo el ancho debajo (2026-08-18).
    // Antes eran una columna angosta de 260px y un panel medio vacío al lado:
    // con solo cuatro redes, la columna desperdiciaba media pantalla y el
    // detalle no llenaba la otra mitad.
    <div className="space-y-4">
      <div className={`grid gap-2.5 sm:grid-cols-2 ${hayYouTube ? "lg:grid-cols-5" : "lg:grid-cols-4"}`}>
        {redesVisibles.map((r) => {
          const n = cuenta(r.tipo);
          const activa = seleccion === r.tipo;
          return (
            <button
              key={r.tipo}
              onClick={() => setSeleccion(r.tipo)}
              // Sobre el verde hondo: la elegida en blanco (salta), el resto
              // en un velo claro. `bg-arena/60` acá daba un gris sucio — el
              // arena semitransparente sobre oscuro pierde su color.
              className={`flex w-full items-center gap-3 rounded-tarjeta px-3.5 py-3 text-left transition ${
                activa
                  ? "bg-carta ring-2 ring-brasa"
                  : "bg-arena/10 ring-1 ring-arena/15 hover:bg-arena/20"
              }`}
            >
              <span
                className="grid h-9 w-9 shrink-0 place-items-center rounded-full"
                style={{ backgroundColor: `${r.color}1a`, color: r.color }}
              >
                <r.Icono className="h-5 w-5" />
              </span>
              <span className="min-w-0 flex-1">
                <span className={`block text-[0.92rem] font-semibold ${activa ? "text-tinta" : "text-arena"}`}>
                  {r.nombre}
                </span>
                {/* MIENTRAS CARGA NO SE AFIRMA NADA (2026-08-19). Antes decía
                    "Sin conectar" desde el primer render —porque la lista
                    todavía estaba vacía— así que alguien con WhatsApp conectado
                    leía que no lo estaba, y un segundo después cambiaba. Un
                    guion no miente. */}
                <span className={`block text-[0.75rem] ${activa ? "text-frio" : "text-arena/60"}`}>
                  {cargando ? "—" : n > 0 ? `${n} conectada${n > 1 ? "s" : ""}` : "Sin conectar"}
                </span>
              </span>
              {n > 0 && <span className="h-2 w-2 shrink-0 rounded-full bg-ok" />}
            </button>
          );
        })}
      </div>

      {/* El detalle en BLANCO sobre la sección oscura: acá hay listas de
          cuentas, links y formularios pensados para fondo claro. El contraste
          marca la estructura —eliges arriba, operas abajo— sin obligar a
          reescribir cada control. */}
      <div className="rounded-tarjeta bg-carta p-5">
        <div className="flex items-center gap-3">
          <span
            className="grid h-11 w-11 place-items-center rounded-full"
            style={{ backgroundColor: `${red.color}1a`, color: red.color }}
          >
            <red.Icono className="h-6 w-6" />
          </span>
          <div>
            <h3 className="text-[1.05rem] font-bold text-tinta">{red.nombre}</h3>
            <p className="text-[0.82rem] text-frio">{red.descripcion}</p>
          </div>
        </div>

        <div className="mt-5">
          {/* WhatsApp: su propio componente de conexión + cuentas conectadas */}
          {red.tipo === "whatsapp" ? (
            <div className="space-y-4">
              {/* Mientras carga, un placeholder del alto de la lista: antes se
                  saltaba directo al formulario de conectar —invitando a
                  conectar un número que ya estaba— y después la lista aparecía
                  empujando el botón hacia abajo. */}
              {cargando && <div className="h-16 animate-pulse rounded-lg bg-arena/40" />}
              {!cargando && conexiones.length > 0 && (
                <div className="space-y-2">
                  <p className="text-[0.78rem] font-bold uppercase tracking-wide text-frio">Números conectados</p>
                  {conexiones.map((c) => (
                    <div key={c.id} className="space-y-3 rounded-lg bg-arena/40 px-3.5 py-2.5">
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="truncate text-[0.9rem] font-semibold text-tinta">{c.nombre || c.cuentaExterna}</p>
                          <p className="truncate text-[0.75rem] text-frio">
                            conectado el {new Date(c.creadoEn).toLocaleDateString("es-PE")}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <button
                            onClick={() => alternar(c)}
                            title={estaPausado(c) ? "Reactivar: el bot vuelve a responder por aquí" : "Pausar: el bot deja de responder, pero los mensajes siguen llegando"}
                            className={`rounded-chip px-2.5 py-1 text-[0.72rem] font-bold ${
                              !estaPausado(c) ? "bg-ok/12 text-ok" : "bg-calor/12 text-calor"
                            }`}
                          >
                            {estaPausado(c) ? "Pausado · Reactivar" : "Activo"}
                          </button>
                          <button
                            onClick={() => desconectar(c)}
                            title="Quitar este número de LeadAI (para pausar el bot usa el botón Activo)"
                            className="rounded-chip px-2 py-1 text-[0.72rem] font-semibold text-frio transition hover:bg-alerta/10 hover:text-alerta"
                          >
                            Quitar
                          </button>
                        </div>
                      </div>
                      {/* A QUÉ LOCAL ATIENDE ESTE NÚMERO (2026-08-25).
                          Solo con más de un local: con uno solo no hay nada
                          que elegir y el selector sería ruido.

                          "Todos los locales" es una opción válida, no un
                          error: un negocio puede tener un único WhatsApp para
                          toda la cadena. */}
                      {locales.length > 1 && (
                        <label className="flex flex-wrap items-center gap-2 text-[0.8rem] text-tinta-2">
                          <span>Atiende a:</span>
                          <select
                            value={c.sucursalId ?? ""}
                            onChange={(e) => asignarLocal(c, e.target.value)}
                            className="rounded-chip bg-carta px-2.5 py-1 text-[0.8rem] text-tinta ring-1 ring-linea focus:ring-2 focus:ring-brasa"
                          >
                            <option value="">Todos los locales</option>
                            {locales.map((l) => (
                              <option key={l.id} value={l.id}>{l.nombre}</option>
                            ))}
                          </select>
                        </label>
                      )}
                      <CompartirCanal canal={c} onGuardado={cargar} />
                    </div>
                  ))}
                </div>
              )}
              {/* UN SEGUNDO NUMERO PARA OTRO RUBRO VA EN OTRA EMPRESA
                  (2026-08-24).
                  
                  Dos numeros en la MISMA empresa se conectan bien y reciben
                  bien, pero al responder se elige un canal cualquiera
                  (`core/envio.ts`): un cliente del estudio juridico puede
                  recibir la respuesta desde el numero de la inmobiliaria, sin
                  ningun error visible. Ademas comparten playbook, asi que la
                  IA contestaria igual en los dos rubros.

                  El aviso va ACA, pegado al boton, y no en la documentacion:
                  es el segundo exacto en que alguien se equivoca. Solo aparece
                  con un numero ya conectado — antes de eso no hay decision que
                  tomar. */}
              {!cargando && conexiones.length > 0 && (
                <div className="space-y-1.5 rounded-lg bg-tibio-suave/50 px-3.5 py-2.5 text-[0.82rem] text-tinta-2 ring-1 ring-tibio/30">
                  <p>
                    <b className="text-tinta">¿Es de otro negocio?</b> Conviene crearle su propia
                    empresa: así la IA responde distinto en cada una y los clientes no se mezclan.
                    Puedes cambiar de empresa desde el selector de arriba.
                  </p>
                  {/* SUCURSALES NO SE MANDAN SOLAS A OTRA EMPRESA (2026-08-25).
                      Con el mismo negocio en varios locales, "crea otra
                      empresa" es el consejo CARO: carga todo de nuevo, paga
                      otro plan y pierde las ventas juntas. Todavía no hay
                      soporte real de sucursales, así que se les pide que
                      escriban en vez de empujarlos a un camino que les sale
                      peor y encima nos hace ver mal. */}
                  <p>
                    <b className="text-tinta">¿Es otro local del mismo negocio?</b> Escríbenos antes
                    de conectarlo — lo configuramos contigo para que no cargues todo dos veces.
                  </p>
                </div>
              )}
              {/* CON UN NÚMERO CONECTADO, EL FORMULARIO NO SALE (2026-09-04,
                  Jonathan viéndolo en vivo: "no debería salir, evitemos
                  errores por los usuarios"). La regla es un número por
                  empresa: ofrecer "¿el otro número ya usa WhatsApp?" debajo
                  de un número Activo confunde — parece un paso pendiente. El
                  segundo número va en otra empresa, y eso ya lo dice el aviso
                  de arriba. */}
              {!cargando && conexiones.length === 0 && (
                <ConectarWhatsApp onConectado={cargar} />
              )}
            </div>
          ) : (
            <>
              {/* ELIGE CUÁL CONECTAR (2026-08-27). Meta devolvió varias
                  páginas y ninguna se guardó todavía: cada una contaría contra
                  el límite de canales de su plan. */}
              {pendientes.length > 0 && (
                <div className="rounded-tarjeta bg-brasa-suave p-4">
                  <p className="text-[0.9rem] font-bold text-tinta">
                    Tienes {pendientes.length} cuentas. ¿Cuál quieres conectar?
                  </p>
                  <p className="mt-1 text-[0.82rem] text-tinta-2">
                    Solo la que elijas se conecta y cuenta en tu plan. Las demás
                    quedan como están.
                  </p>
                  <div className="mt-3 space-y-2">
                    {pendientes.map((c) => (
                      /* Igual que las cuentas ya conectadas: en el celular se
                         apila para que el nombre y el ID se lean ENTEROS. Acá
                         importa más todavía —es la pantalla donde se elige una
                         página entre varias, y el ID es lo único que las
                         distingue cuando dos se llaman parecido—. */
                      <div
                        key={c.cuentaExterna}
                        className="flex flex-col gap-2 rounded-lg bg-carta px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-3"
                      >
                        <div className="min-w-0">
                          <p className="text-[0.88rem] font-semibold text-tinta sm:truncate">
                            {c.nombre ?? c.cuentaExterna}
                          </p>
                          <p className="break-all text-[0.72rem] text-frio tabular-nums">{c.cuentaExterna}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => void conectarElegida(seleccion, c.cuentaExterna)}
                          disabled={Boolean(eligiendo)}
                          className="shrink-0 rounded-chip bg-brasa px-3.5 py-1.5 text-[0.8rem] font-bold text-sobre-brasa transition disabled:opacity-60"
                        >
                          {eligiendo === c.cuentaExterna ? "Conectando…" : "Conectar esta"}
                        </button>
                      </div>
                    ))}
                  </div>
                  {errorElegir && (
                    <p className="mt-2 text-[0.82rem] font-semibold text-alerta">{errorElegir}</p>
                  )}
                </div>
              )}

              {/* Conexiones existentes de esta red */}
              {cargando ? (
                <p className="text-[0.85rem] text-frio">Cargando…</p>
              ) : conexiones.length > 0 ? (
                <div className="space-y-2">
                  <p className="text-[0.78rem] font-bold uppercase tracking-wide text-frio">Cuentas conectadas</p>
                  {conexiones.map((c) => (
                    /* EN EL CELULAR SE APILA (2026-09-20). Con los botones al
                       costado y `shrink-0`, en 390px no quedaba ancho para el
                       texto: el nombre salía "Norac …" y el ID "1206670…".
                       Ese ID es justo lo que hay que poder LEER —es lo que Meta
                       pide ver en el video del App Review, y lo que identifica
                       la cuenta cuando alguien tiene varias—. Apilado se ve
                       entero; desde `sm` vuelve a la fila de siempre. */
                    <div key={c.id} className="flex flex-col gap-2 rounded-lg bg-arena/40 px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                      <div className="min-w-0">
                        <p className="text-[0.9rem] font-semibold text-tinta sm:truncate">{c.nombre || c.cuentaExterna}</p>
                        <p className="text-[0.75rem] text-frio sm:truncate">
                          {/* El ID no se parte a la mitad: `break-all` lo deja
                              caer entero en dos líneas antes que recortarlo. */}
                          <span className="break-all tabular-nums">{c.cuentaExterna}</span>
                          {" · conectada el "}
                          {new Date(c.creadoEn).toLocaleDateString("es-PE")}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {/* En YouTube no hay mensajes que pausar: solo se publica. */}
                        {c.tipo !== "youtube" && <button
                          onClick={() => alternar(c)}
                            title={estaPausado(c) ? "Reactivar: el bot vuelve a responder por aquí" : "Pausar: el bot deja de responder, pero los mensajes siguen llegando"}
                          className={`rounded-chip px-2.5 py-1 text-[0.72rem] font-bold ${
                            !estaPausado(c) ? "bg-ok/12 text-ok" : "bg-calor/12 text-calor"
                          }`}
                        >
                          {estaPausado(c) ? "Pausado · Reactivar" : "Activo"}
                        </button>}
                        <button
                          onClick={() => desconectar(c)}
                          title={`Quitar esta cuenta de ${red.nombre} de LeadAI${c.tipo === "youtube" ? "" : " (para pausar el bot usa el botón Activo)"}`}
                          className="rounded-chip px-2 py-1 text-[0.72rem] font-semibold text-frio transition hover:bg-alerta/10 hover:text-alerta"
                        >
                          Quitar
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-[0.85rem] text-frio">Todavía no conectaste ninguna cuenta de {red.nombre}.</p>
              )}

              {/* UNA cuenta por red por empresa (acuerdo con Jonathan,
                  reafirmado 2026-08-26): con una ya conectada, el botón de
                  conectar desaparece — para cambiar, se desconecta primero. */}
              {conexiones.length > 0 ? (
                <p className="mt-3 text-[0.78rem] text-frio">
                  Para usar otra cuenta de {red.nombre}, primero desconecta la actual.
                </p>
              ) : (
                <>
                  <button
                    onClick={() => conectarOAuth(red.tipo)}
                    disabled={conectando}
                    className="mt-4 inline-flex items-center gap-2 rounded-tarjeta bg-brasa px-5 py-2.5 text-[0.92rem] font-semibold text-sobre-brasa transition hover:bg-brasa-hondo disabled:opacity-60"
                  >
                    {conectando ? "Abriendo…" : `Conectar ${red.nombre}`}
                  </button>
                  {/* En el celular no se abre "una ventana": esta misma
                      pestaña navega a la red y vuelve al terminar. Decir lo
                      que NO va a pasar deja al dueño esperando algo que no
                      llega (2026-09-09). */}
                  <p className="mt-2 text-[0.75rem] text-frio">
                    {enCelular
                      ? `Te llevamos a ${red.nombre} para que autorices, y vuelves acá al terminar.`
                      : `Se abre una ventana para que autorices con ${red.nombre}.`}
                  </p>
                  {errorConexion && (
                    <p className="mt-2 rounded-tarjeta bg-alerta-suave px-3 py-2 text-[0.8rem] text-alerta-hondo">
                      {errorConexion}
                    </p>
                  )}
                </>
              )}
              {/* TikTok NO trae mensajes (2026-08-26, Jonathan esperó un DM
                  que nunca podía llegar): TikTok no abre su API de mensajes
                  al público — esta conexión es SOLO para publicar. Decirlo
                  acá evita que cada dueño espere una bandeja que no existe. */}
              {red.tipo === "tiktok" && (
                <p className="mt-3 rounded-xl bg-arena px-3.5 py-2.5 text-[0.8rem] text-tinta-2">
                  📌 TikTok solo permite <b>publicar videos</b> desde apps como LeadAI — sus
                  mensajes directos no llegan al panel (TikTok aún no lo permite a nadie).
                  Tus conversaciones siguen por WhatsApp, Instagram y Messenger.
                </p>
              )}

              {red.tipo === "youtube" && (
                <p className="mt-3 rounded-xl bg-arena px-3.5 py-2.5 text-[0.8rem] text-tinta-2">
                  📌 Esta conexión es solo para <b>publicar videos</b>. Un video vertical de hasta
                  3 minutos sale como Short. Los comentarios de YouTube no llegan al panel.
                </p>
              )}

              {/*
                CUENTA PUBLICITARIA DE TIKTOK (2026-09-21).
                Es OTRA conexion que la de arriba: aquella publica videos,
                esta trae los LEADS de los formularios de tus anuncios para
                que caigan en el panel y el bot los atienda, en vez de
                quedarse en TikTok Ads Manager. El backend ya la tenia
                completa desde hace semanas; faltaba el boton.
              */}
              {red.tipo === "tiktok" && adsConfigurado && (
                <div className="mt-4 rounded-xl border border-arena bg-carta p-3.5">
                  <p className="text-[0.88rem] font-bold text-tinta">Anuncios de TikTok</p>
                  <p className="mt-0.5 text-[0.8rem] text-frio">
                    Conecta tu cuenta publicitaria y los leads de tus formularios de
                    anuncios entran solos al panel, listos para que el bot los atienda.
                  </p>

                  {tiktokAds.length > 0 ? (
                    <div className="mt-3 space-y-2">
                      {tiktokAds.map((a) => (
                        <div
                          key={a.id}
                          className="flex flex-col gap-2 rounded-lg bg-arena/40 px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div className="min-w-0">
                            <p className="text-[0.88rem] font-semibold text-tinta sm:truncate">
                              {a.nombre || "Cuenta publicitaria"}
                            </p>
                            <p className="text-[0.74rem] text-frio">
                              <span className="break-all tabular-nums">{a.advertiserId}</span>
                              {" · conectada el "}
                              {new Date(a.creadoEn).toLocaleDateString("es-PE")}
                            </p>
                          </div>
                          <button
                            onClick={() => quitarTiktokAds(a.advertiserId)}
                            className="shrink-0 rounded-chip px-2 py-1 text-[0.72rem] font-semibold text-frio transition hover:bg-alerta/10 hover:text-alerta"
                          >
                            Desconectar
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <>
                      <button
                        onClick={conectarTiktokAds}
                        className="mt-3 inline-flex items-center gap-2 rounded-tarjeta bg-arena px-4 py-2 text-[0.88rem] font-semibold text-tinta transition hover:bg-arena/70"
                      >
                        Conectar cuenta publicitaria
                      </button>
                      <p className="mt-2 text-[0.75rem] text-frio">
                        {enCelular
                          ? "Te llevamos a TikTok para que autorices, y vuelves acá al terminar."
                          : "Se abre una ventana de TikTok para que autorices tu cuenta de anuncios."}
                      </p>
                    </>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// Compartir un número con otros negocios del mismo dueño (caso vendedora
// multiempresa): el ruteo lo decide el backend (continuidad → IA → pregunta).
function CompartirCanal({ canal, onGuardado }: { canal: Canal; onGuardado: () => void }) {
  const empresaActiva = leerEmpresaActiva();
  const otras = (leerSesion()?.empresas ?? []).filter((e) => e.tenantId !== empresaActiva);
  const [abierto, setAbierto] = useState(false);
  const [marcadas, setMarcadas] = useState<string[]>(canal.compartirCon ?? []);
  const [guardando, setGuardando] = useState(false);
  if (otras.length === 0) return null;

  const compartidoCon = (canal.compartirCon ?? []).length;

  async function guardar() {
    setGuardando(true);
    await actualizarCanal(canal.id, { compartirCon: marcadas });
    setGuardando(false);
    setAbierto(false);
    onGuardado();
  }

  return (
    <div className="border-t border-linea/60 pt-2.5">
      <button
        type="button"
        onClick={() => setAbierto(!abierto)}
        className="text-[0.78rem] font-semibold text-frio underline underline-offset-2 hover:text-tinta"
      >
        {compartidoCon > 0
          ? `Este número atiende ${compartidoCon + 1} negocios · editar`
          : "¿Este número también atiende otros de tus negocios? Compartilo →"}
      </button>
      {abierto && (
        <div className="mt-2.5 space-y-2">
          <p className="text-[0.75rem] text-frio">
            Los mensajes que lleguen a este número se atenderán según el negocio del que pregunte
            el cliente (LeadAI lo detecta sola, y si no queda claro, le ofrece la lista).
          </p>
          {otras.map((e) => (
            <label key={e.tenantId} className="flex items-center gap-2 text-[0.85rem] text-tinta">
              <input
                type="checkbox"
                checked={marcadas.includes(e.tenantId)}
                onChange={(ev) =>
                  setMarcadas(
                    ev.target.checked
                      ? [...marcadas, e.tenantId]
                      : marcadas.filter((t) => t !== e.tenantId),
                  )
                }
              />
              {e.nombre}
            </label>
          ))}
          <button
            type="button"
            onClick={guardar}
            disabled={guardando}
            className="rounded-full bg-brasa px-4 py-1.5 text-[0.8rem] font-semibold text-sobre-brasa transition hover:brightness-95 disabled:opacity-60"
          >
            {guardando ? "Guardando…" : "Guardar"}
          </button>
        </div>
      )}
    </div>
  );
}
