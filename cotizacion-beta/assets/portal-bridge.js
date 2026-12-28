window.PORTAL_EXTERNO = true;
/* Integracion del portal de referencia con el puente (Supabase -> AWS). Se carga DESPUES del script original.
 * Sustituye SOLO: acceso (Supabase Auth + system.ping) y guardado de cotizacion (quote.save).
 * No toca el motor financiero (recalculate, buildSchedule, ...). Token solo en memoria: nunca en localStorage.
 * Requiere window.SUPERVISOR_CONFIG.SUPABASE_PUBLISHABLE_KEY (config.js, igual que los demas pilotos). */
(function () {
  "use strict";
  var BASE = "https://jlcwxjstxpzrhjgokfwj.supabase.co", DOMINIO = "@accesos.totalsf.com.pe";
  var sesion = null;        // { token, role, company, workerCode, displayName }
  // Cada sesion tiene su "generacion" y su AbortController: al cerrar sesion se cancelan las consultas en vuelo y se ignora todo lo que responda despues.
  // Las solicitudes YA entregadas a Supabase no se tocan (siguen en la cola y se recuperan al volver a entrar).
  var gen = 0, abortador = new AbortController();
  function cancelar() { gen++; try { abortador.abort(); } catch (e) { /* nada */ } abortador = new AbortController(); }
  var silencio = function (e) { return !!e && e.message === "cancelado"; };
  var uuid = function () { if (crypto.randomUUID) { return crypto.randomUUID(); } var b = crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128; var h = Array.prototype.map.call(b, function (x) { return ("0" + x.toString(16)).slice(-2); }).join(""); return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20); };
  var $ = function (id) { return document.getElementById(id); };
  var esperar = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

  function api(method, path, body, prefer, token) {
    var h = { "apikey": (window.SUPERVISOR_CONFIG || {}).SUPABASE_PUBLISHABLE_KEY || "", "Content-Type": "application/json" };
    if (token || (sesion && sesion.token)) { h["Authorization"] = "Bearer " + (token || sesion.token); }
    if (prefer) { h["Prefer"] = prefer; }
    return fetch(BASE + path, { method: method, headers: h, body: body ? JSON.stringify(body) : undefined, credentials: "omit", cache: "no-store", signal: abortador.signal })
      .then(function (r) { return r.text().then(function (t) { var j = null; try { j = t ? JSON.parse(t) : null; } catch (e) { j = null; } return { status: r.status, body: j }; }); })
      .catch(function (e) { if (e && e.name === "AbortError") { throw new Error("cancelado"); } throw e; });
  }

  // Envia un comando y espera su resultado (AWS lo procesa). Devuelve {estado, resultado, codigo, mensaje}.
  async function comando(tipo, payload, clave, tope) {
    var r = await api("POST", "/rest/v1/bridge_commands?select=id,requester_id", { idempotency_key: clave || uuid(), command_type: tipo, payload: payload }, "return=representation");
    if (r.status === 401) { throw new Error("sesion"); }
    if (r.status === 409) { return { estado: "duplicado" }; }
    if (r.status !== 201) { throw new Error("envio_" + r.status); }
    var id = r.body[0].id, fin = Date.now() + (tope || 30000), tk0 = sesion && sesion.token, g0 = gen;
    while (Date.now() < fin) {
      await esperar(1500);
      if (g0 !== gen || !sesion || sesion.token !== tk0) { throw new Error("cancelado"); }       // se cerro la sesion: ya no se consulta
      var g = await api("GET", "/rest/v1/bridge_commands?id=eq." + encodeURIComponent(id) + "&select=status,result,error_code,error_message");
      if (g.status === 401) { throw new Error("sesion"); }
      var c = g.body && g.body[0];
      if (c && (c.status === "done" || c.status === "rejected" || c.status === "failed")) {
        return { estado: c.status, resultado: c.result, codigo: c.error_code, mensaje: c.error_message };
      }
    }
    return { estado: "pendiente" };       // AWS no respondio a tiempo: el comando sigue en cola
  }

  // El aviso (#toastBanner) vive dentro de #appShell, oculto durante el acceso: mientras se ve el acceso, se muestra bajo el formulario.
  var avisoOriginal = window.showToast, hogar = $("toastBanner").parentNode, siguiente = $("toastBanner").nextSibling;
  window.showToast = function () {
    var b = $("toastBanner"), f = $("portalLoginForm");
    if (f && !$("loginScreen").classList.contains("hidden")) { f.parentNode.insertBefore(b, f.nextSibling); }
    else if (b.parentNode !== hogar) { hogar.insertBefore(b, siguiente); }
    return avisoOriginal.apply(this, arguments);
  };

  // ---- acceso real --------------------------------------------------------------------------------------------
  function prepararFormulario() {
    var e = $("portalLoginEmail");
    if (e) { e.type = "text"; e.placeholder = "su identificador de acceso"; e.removeAttribute("maxlength"); e.setAttribute("maxlength", "254"); }
  }
  async function iniciar(event) {
    event.preventDefault();
    var elegido = window.selectedPortalRole || (typeof selectedPortalRole !== "undefined" ? selectedPortalRole : null);
    var id = $("portalLoginEmail").value.trim().toLowerCase(), pw = $("portalLoginPassword").value;
    $("portalLoginPassword").value = "";
    if (!id || !pw || !elegido) { return; }
    var email = id.indexOf("@") > 0 ? id : id + DOMINIO;
    try {
      var a = await api("POST", "/auth/v1/token?grant_type=password", { email: email, password: pw });
      if (a.status !== 200) { showToast("No se pudo iniciar sesión (HTTP " + a.status + "). Verifique sus datos.", "warning"); return; }
      showToast("Sesión válida. Confirmando permisos con AWS…", "info");
      var tk = a.body.access_token;
      sesion = { token: tk };
      var p = await comando("system.ping", { nonce: "portal" }, null, 25000);
      if (p.estado !== "done") { sesion = null; showToast("AWS no confirmó su perfil (" + (p.codigo || p.estado) + "). Intente más tarde.", "warning"); return; }
      var r = p.resultado;
      var rolPortal = r.role === "total" ? "total" : "seller";
      if (rolPortal !== elegido) { sesion = null; showToast("Esta cuenta no corresponde al acceso elegido.", "warning"); return; }
      sesion = { token: tk, role: r.role, company: r.company, workerCode: r.worker_code || "", displayName: r.display_name || "" };
      enterPortal(rolPortal);
      aplicarIdentidad();
      showToast("Acceso verificado: " + (sesion.displayName || sesion.role) + ".", "success");
      if (sesion.role === "worker") { recuperar(); }
    } catch (err) {
      if (silencio(err)) { return; }
      sesion = null; showToast(err.message === "sesion" ? "Sesión no válida." : "Sin conexión con el puente.", "warning");
    }
  }
  function aplicarIdentidad() {
    if (!sesion) { return; }
    var badge = $("roleBadge"); if (badge) { badge.textContent = (sesion.role === "total" ? "TOTAL" : "SANTA CLARA") + " · " + (sesion.displayName || sesion.workerCode || sesion.role); }
    if (sesion.role === "worker") {       // el asesor sale de la sesion, no del formulario
      var ex = $("executiveInput"), cs = $("sellerCodeInput");
      if (ex) { ex.value = sesion.displayName || sesion.workerCode; ex.readOnly = true; }
      if (cs) { cs.value = sesion.workerCode; cs.readOnly = true; }
      var st = $("quoteCommercialStatus");   // el asesor solo emite Borrador / Enviada; la evaluacion es de TOTAL
      if (st) { Array.prototype.forEach.call(st.options, function (o) { if (o.value !== "Borrador" && o.value !== "Enviada al Cliente") { o.disabled = true; o.hidden = true; } }); }
    }
  }
  // ---- cierre de sesion: nada de la sesion anterior queda en la pestana -------------------------------------------------
  var sinEnviar = function () { return Object.keys(envios).map(function (k) { return envios[k]; }).filter(function (e) { return e.estado === "pendiente" && e.cuerpo && !e.id; }); };
  function limpiarMemoria() {
    envios = {}; porCodigo = {}; edicion = null; abriendo = false; vigilando = false; ultimoRefresco = 0;
    hist = { items: [], total: 0, next: null, cargado: false, cargando: false, aviso: "", cargas: 0 };
    try {
      state.savedQuotes = []; state.prepayments = []; state.nextPrepaymentId = 1;
      state.baseSchedule = []; state.lastSchedule = []; state.lastTotals = {}; state.lastSummary = {};
      ["clientRucInput", "clientNameInput", "clientContactInput", "clientPhoneInput", "clientEmailInput", "executiveInput", "sellerCodeInput", "savedSearchInput"].forEach(function (i) { var x = $(i); if (x) { x.value = ""; x.readOnly = false; } });
      var hoy = new Date(), iso = hoy.getFullYear() + "-" + ("0" + (hoy.getMonth() + 1)).slice(-2) + "-" + ("0" + hoy.getDate()).slice(-2);
      ["quoteDateInput", "startDateInput"].forEach(function (i) { var x = $(i); if (x) { x.value = iso; } });
      aplicarPredeterminados();                         // flota, tasas, plazo... otra vez los de la configuracion ficticia vigente
      var sct = $("clientSectorSelect"); if (sct) { sct.selectedIndex = 0; }
      var est = $("quoteCommercialStatus"); if (est) { est.value = "Borrador"; Array.prototype.forEach.call(est.options, function (o) { o.disabled = false; o.hidden = false; }); }
      renderPrepaymentsList(); autoAdjustFirstDueDate(); recalculateAssetsAndSync(); recalculate();
      state.codeEdited = false; var cod = $("quoteCodeInput"); if (cod) { cod.value = newQuoteCode(); }
      syncHeaderMeta(); renderProposalDocument(); renderSavedQuotesList();
    } catch (e) { /* la recarga de la pagina (abajo) deja todo en blanco de todos modos */ }
    var tb = $("savedQuotesTableBody"); if (tb) { tb.innerHTML = ""; }
    var bd = $("roleBadge"); if (bd) { bd.textContent = "SANTA CLARA"; }
    var hs = $("historialEstado"); if (hs) { hs.textContent = ""; }
  }
  var salirOriginal = window.logoutPortal;
  window.logoutPortal = function () {
    if (sesion) {
      var sin = sinEnviar();     // lo que AUN no llego a Supabase solo existe en esta pestana: se avisa antes de perderlo
      if (sin.length && !window.confirm("Hay " + sin.length + " cotización(es) que todavía no llegaron al servidor de TOTAL (sin conexión). Si cierra la sesión se perderán. ¿Cerrar la sesión de todos modos?")) { return; }
      var t = sesion.token; cancelar(); sesion = null;
      if (t) { try { fetch(BASE + "/auth/v1/logout?scope=local", { method: "POST", headers: { "apikey": (window.SUPERVISOR_CONFIG || {}).SUPABASE_PUBLISHABLE_KEY || "", "Authorization": "Bearer " + t }, keepalive: true, credentials: "omit" }).catch(function () {}); } catch (e) { /* nada */ } }
    }
    limpiarMemoria();
    var r = salirOriginal.apply(this, arguments);
    if (!window.__PRUEBA_NO_RELOAD__) { location.reload(); }     // la memoria de la pestana queda vacia por construccion; el indicador solo existe para las pruebas
    return r;
  };
  window.addEventListener("pageshow", function (ev) { if (ev.persisted && sesion) { location.reload(); } });   // «Atras» desde la cache del navegador: no mostrar una sesion cerrada
  window.submitPortalLogin = iniciar;
  var enterOriginal = window.enterPortal;      // aplicar identidad tambien en el re-ingreso
  window.enterPortal = function (role) { var r = enterOriginal.apply(this, arguments); aplicarIdentidad(); return r; };

  // ---- persistencia de cotizaciones ---------------------------------------------------------------------------
  var ESTADO = { "Borrador": "borrador", "Enviada al Cliente": "enviada" };
  var OPCION = { borrador: "Borrador", enviada: "Enviada al Cliente" };
  function limpio(o) { Object.keys(o).forEach(function (k) { if (o[k] === "" || o[k] === null || o[k] === undefined) { delete o[k]; } }); return o; }
  var MOTOR_NAV = "js-5.2";            // version del motor del navegador (informativa; AWS recalcula con su propio motor)
  // Payload COMPACTO: solo ENTRADAS. Flota y prepagos viajan como arreglos; los campos vacios no se envian; nada se trunca.
  function payloadCotizacion(q) {
    var v = function (id) { return $(id).value; }, n = function (id) { return parseFloat(v(id)) || 0; };
    var s = state.lastSummary || {};
    return {
      code: q.code, date: q.date, commercial_status: ESTADO[q.commercialStatus] || "borrador",
      branch: q.branch || undefined,
      client: limpio({ doc: q.ruc, name: q.client, sector: q.sector, contact: q.contact, phone: q.phone, email: q.email }),
      operation_type: q.operationType, currency: q.currency,
      assets: state.assets.map(function (a) { return [a.model, a.bodyType || "", a.spec || "", parseInt(a.qty, 10) || 1, parseFloat(a.unitPrice) || 0]; }),
      params: limpio({
        asset_price_mode: v("assetPriceModeSelect"), asset_insurance_rate: n("assetInsuranceRateInput"),
        insurance_emission_pct: n("insuranceEmissionPctInput"), gps_billing_type: v("gpsBillingTypeSelect"), gps_unit_cost: n("gpsUnitCostInput"),
        gps_coverage: v("gpsCoverageSelect"), amount: n("amountInput"), periodicity: v("periodicitySelect"), day_base: v("dayBaseSelect"),
        start_date: v("startDateInput"), first_due_date: v("firstDueDateInput"), grace_total: parseInt(v("graceTotalInput"), 10) || 0,
        grace_partial: parseInt(v("gracePartialInput"), 10) || 0, grace_order: v("graceOrderSelect"), sim_asset_insurance: n("simAssetInsuranceInput"),
        sim_gps_monthly: n("simGpsMonthlyInput"), structuring_fee_pct: n("structuringFeePctInput"), monthly_fee: n("monthlyFeeInput"),
        prepayments: state.prepayments.map(function (p) { return [parseInt(p.period, 10) || 1, parseFloat(p.amount) || 0, p.mode === "reduce_term" ? "t" : "c"]; })
      }),
      down_pct: q.downPct, residual_pct: q.resPct, tea: q.tea, term: q.term,
      policy_version: appConfig.version, motor: MOTOR_NAV,
      base_version: (edicion && edicion.code === q.code && edicion.editable) ? edicion.version : undefined,      // al editar una cotizacion de AWS: sobre que version se edito
      rep: { principal: s.principal || 0, installment: s.regularInstallment || 0, tcea: s.tcea || 0 }   // informativo: AWS NO lo usa
    };
  }
  if (window.__PRUEBA_PORTAL__) { window.__payloadCotizacion = payloadCotizacion; }   // solo para pruebas automaticas
  // ---- envios: estados, reintentos con la MISMA clave de idempotencia, recuperacion e historial ------------------------
  // Todo en MEMORIA de la pestana. Nada se guarda en el navegador: lo pendiente se recupera de la cola del propio usuario (RLS) al volver a entrar.
  var edicion = null;     // {code, version, editable} cuando el formulario viene de una cotizacion guardada en AWS
  var envios = {};        // clave de idempotencia -> { clave, code, huella, cuerpo, id, estado, resultado, error, recuperado }
  var porCodigo = {};     // N.o de cotizacion -> clave vigente
  var hist = { items: [], total: 0, next: null, cargado: false, cargando: false, aviso: "", cargas: 0 };
  var vigilando = false, ultimoRefresco = 0;
  var ESTADO_UI = { pending: "pendiente", processing: "procesando", done: "guardada", rejected: "rechazada", failed: "rechazada" };
  var ETIQUETA = { pendiente: "Pendiente", procesando: "Procesando", guardada: "Guardada", rechazada: "Rechazada" };
  var CLASE = { pendiente: "bg-amber-100 text-amber-900 border-amber-300", procesando: "bg-sky-100 text-sky-900 border-sky-200",
                guardada: "bg-emerald-100 text-emerald-900 border-emerald-200", rechazada: "bg-red-100 text-red-900 border-red-200" };
  var enc = encodeURIComponent;
  var activo = function (e) { return e.estado === "pendiente" || e.estado === "procesando"; };

  // Encola un comando con una clave dada. Si la clave ya existe (reintento) se RETOMA el comando existente: nunca se duplica.
  async function encolar(tipo, cuerpo, clave) {
    var r = await api("POST", "/rest/v1/bridge_commands?select=id,status", { idempotency_key: clave, command_type: tipo, payload: cuerpo }, "return=representation");
    if (r.status === 401) { throw new Error("sesion"); }
    if (r.status === 201) { return { id: r.body[0].id, status: r.body[0].status }; }
    if (r.status === 409) {
      var g = await api("GET", "/rest/v1/bridge_commands?idempotency_key=eq." + enc(clave) + "&select=id,status,result,error_code,error_message");
      if (g.status === 401) { throw new Error("sesion"); }
      if (g.status === 200 && g.body && g.body[0]) { return g.body[0]; }
    }
    throw new Error("envio_" + r.status);
  }
  function aplicar(e, fila) {          // actualiza un envio con lo que informa la cola; devuelve true si cambio de estado
    var nuevo = ESTADO_UI[fila.status] || "pendiente", antes = e.estado;
    e.id = fila.id || e.id; e.estado = nuevo;
    if (nuevo === "guardada") { if (edicion && edicion.code === e.code && fila.result && fila.result.version) { edicion.version = fila.result.version; } e.resultado = fila.result || e.resultado; e.cuerpo = null; e.error = ""; e.cargasAlGuardar = hist.cargas; if (e.resultado && e.resultado.code) { e.code = e.resultado.code; } }
    if (nuevo === "rechazada") { e.error = ((fila.error_code || "") + " " + (fila.error_message || "")).trim() || "rechazada"; e.cuerpo = null; }
    if (e.estado !== antes) { avisarCambio(e, antes); return true; }
    return false;
  }
  function avisarCambio(e, antes) {
    if (e.estado === "guardada" && antes !== undefined) {
      var r = e.resultado || {}, c = r.calc || {};
      if (c.installment !== undefined) {
        showToast("Cotización " + e.code + " guardada en AWS (versión " + r.version + (r.replayed ? ", sin cambios" : "") + "). Cuota calculada por AWS: " + c.installment.toFixed(2) + " · TCEA " + c.tcea.toFixed(2) + " %." + (r.calc_match === false ? " Difiere de la pantalla: prevalece AWS." : ""), "success");
      } else { showToast("Cotización " + e.code + " guardada en AWS.", "success"); }
    } else if (e.estado === "rechazada") { showToast("AWS rechazó la cotización " + e.code + ": " + e.error, "warning"); }
  }
  // Trae los quote.save del propio usuario (la RLS ya los limita) y actualiza/recupera envios. Devuelve cuantos cambiaron a «guardada».
  async function sincronizar() {
    var g0 = gen;
    var g = await api("GET", "/rest/v1/bridge_commands?command_type=eq.quote.save&select=id,idempotency_key,status,result,error_code,error_message,created_at,payload&order=created_at.desc&limit=30");
    if (g0 !== gen) { throw new Error("cancelado"); }
    if (g.status === 401) { throw new Error("sesion"); }
    if (g.status !== 200 || !Array.isArray(g.body)) { return 0; }
    var guardadas = 0, limite = Date.now() - 86400000;
    g.body.forEach(function (f) {
      var e = envios[f.idempotency_key], nuevo = ESTADO_UI[f.status] || "pendiente";
      if (!e) {
        var cod = (f.payload && f.payload.code) || (f.result && f.result.code) || "";
        if (nuevo === "guardada" || (nuevo === "rechazada" && (!cod || Date.parse(f.created_at) < limite))) { return; }     // lo guardado ya esta en el historial; un rechazo sin identificar (AWS vacia su contenido) no es accionable
        e = envios[f.idempotency_key] = { clave: f.idempotency_key, code: cod, huella: null, cuerpo: null, id: f.id, estado: nuevo, resultado: null, error: "", recuperado: true };
        if (cod && !porCodigo[cod]) { porCodigo[cod] = f.idempotency_key; }
        aplicar(e, f);
        return;
      }
      var antes = e.estado; if (aplicar(e, f) && antes !== "guardada" && e.estado === "guardada") { guardadas++; }
    });
    return guardadas;
  }
  // Bucle ligero mientras haya envios en curso: reintenta (misma clave) los que no llegaron a la cola y actualiza estados hasta que AWS responda.
  async function vigilar() {
    if (vigilando) { return; } vigilando = true; var vuelta = 0, g0 = gen;
    try {
      while (g0 === gen && sesion && Object.keys(envios).some(function (k) { return activo(envios[k]); })) {
        var claves = Object.keys(envios);
        for (var i = 0; i < claves.length; i++) {
          var e = envios[claves[i]];
          if (activo(e) && e.cuerpo && !e.id) {        // el envio no llego a encolarse: se reintenta con SU clave
            try { var s = await encolar("quote.save", e.cuerpo, e.clave); if (g0 !== gen) { return; } aplicar(e, s); e.error = ""; } catch (err) { if (err.message === "sesion" || silencio(err)) { throw err; } e.error = "sin conexión; se reintentará"; }
          }
        }
        var guardadas = 0;
        try { guardadas = await sincronizar(); } catch (err) { if (err.message === "sesion" || silencio(err)) { throw err; } }
        pintar();
        if (guardadas) { cargarHistorial(true); }
        if (++vuelta > 150) { break; }                 // ~15 min: despues se reanuda al guardar de nuevo o con «Actualizar»
        await esperar(vuelta < 10 ? 2000 : 6000);
      }
    } catch (err) { if (!silencio(err)) { showToast("La sesión caducó: pulse «Salir» e ingrese de nuevo para ver el estado de sus envíos.", "warning"); } }
    finally { if (g0 === gen) { vigilando = false; pintar(); } }
  }
  async function cargarHistorial(reiniciar) {
    if (!sesion || sesion.role !== "worker" || hist.cargando) { return; }
    hist.cargando = true; hist.aviso = "Consultando AWS…"; pintar(); var g0 = gen;
    try {
      var off = reiniciar ? 0 : (hist.next || 0);
      var r = await comando("quote.list", { offset: off, limit: 8 }, null, 40000);
      if (g0 !== gen) { return; }
      // resultado ya expirado en Supabase (retencion temporal): AWS conserva el original
      if (r.estado === "done" && (!r.resultado || r.resultado.purgado)) { hist.aviso = "El resultado ya expiró en el servidor; pulse «Actualizar»."; }
      else if (r.estado === "done") {
        var x = r.resultado; hist.items = reiniciar ? x.items : hist.items.concat(x.items); hist.total = x.total; hist.next = x.next; hist.cargado = true; hist.aviso = ""; if (reiniciar) { hist.cargas++; }
      } else if (r.estado === "pendiente") { hist.aviso = "AWS aún no responde; pulse «Actualizar» más tarde."; }
      else { hist.aviso = "No se pudo cargar el historial (" + (r.codigo || r.estado) + ")."; }
    } catch (err) { if (silencio(err)) { return; } hist.aviso = err.message === "sesion" ? "Sesión caducada." : (/^envio_/.test(err.message) ? "El servidor aún no admite la consulta de historial (" + err.message.slice(6) + ")." : "Sin conexión con el puente."); }
    hist.cargando = false; pintar();
  }
  window.refrescarHistorial = function () {
    if (Date.now() - ultimoRefresco < 8000) { return; } ultimoRefresco = Date.now();
    sincronizar().catch(function () {}).then(function () { vigilar(); return cargarHistorial(true); });
  };
  window.cargarMasHistorial = function () { if (hist.next !== null) { cargarHistorial(false); } };
  async function recuperar() {         // al entrar: lo pendiente de la cola + historial
    var g0 = gen;
    try { await sincronizar(); } catch (err) { if (silencio(err)) { return; } }
    if (g0 !== gen) { return; }
    vigilar(); await cargarHistorial(true);
  }

  // ---- lista «Mis cotizaciones» (estados reales + historial del servidor) -----------------------------------------------
  function filaServidor(it) { return { code: it.c, date: it.d, client: it.n, units: it.f, branch: it.b, currency: it.m, principal: it.p, version: it.v, comercial: it.s, estado: "guardada", servidor: true }; }
  function pintar() {
    var tb = $("savedQuotesTableBody"); if (!tb || !sesion) { return; }
    var q = (($("savedSearchInput") || {}).value || "").toLowerCase();
    var locales = {}; state.savedQuotes.forEach(function (x) { locales[x.code] = x; });
    var vistos = {}, filas = [];
    var extra = 0;
    Object.keys(envios).forEach(function (k) {           // en curso, rechazados y recien guardados (hasta que el historial los refleje)
      var e = envios[k], l = locales[e.code] || {};
      if (e.estado === "guardada") {
        var rs = e.resultado || {}, h = hist.items.filter(function (it) { return it.c === e.code; })[0];
        if (hist.cargas > (e.cargasAlGuardar || 0) && (!h || h.v >= rs.version)) { return; }      // ya aparece en el historial del servidor
        if (!h) { extra++; } if (h && h.v >= rs.version) { return; }
        vistos[e.code] = 1;
        filas.push({ code: e.code, date: l.date || (h ? h.d : ""), client: l.client || (h ? h.n : ""), units: (h && h.f) || null, branch: l.branch || (h ? h.b : ""), currency: (rs.calc && l.currency) || (h ? h.m : "USD"),
                     principal: (rs.calc || {}).principal, version: rs.version, estado: "guardada", local: !!locales[e.code] });
        return;
      }
      vistos[e.code] = 1;
      filas.push({ code: e.code, date: l.date || "", client: l.client || "", units: null, branch: l.branch || "", currency: l.currency || "USD", principal: l.principal, version: null,
                   estado: e.estado, error: e.error, local: !!locales[e.code] });
    });
    hist.items.forEach(function (it) { if (!vistos[it.c]) { filas.push(filaServidor(it)); } });
    var visibles = filas.filter(function (f) { return (f.code + " " + f.client).toLowerCase().indexOf(q) >= 0; });
    var cuenta = { en: 0, ok: hist.total + extra, mal: 0 };
    Object.keys(envios).forEach(function (k) { var e = envios[k]; if (activo(e)) { cuenta.en++; } else if (e.estado === "rechazada") { cuenta.mal++; } });
    var set = function (id, t) { var x = $(id); if (x) { x.textContent = t; } };
    set("spPendingCount", cuenta.en); set("spSyncedCount", cuenta.ok); set("remoteRejectedCount", cuenta.mal);
    set("historialEstado", hist.aviso || (hist.cargando ? "Consultando AWS…" : ""));
    var mas = $("btnHistorialMas"); if (mas) { mas.hidden = hist.next === null || !hist.cargado; }
    if (!visibles.length) {
      tb.innerHTML = '<tr><td colspan="8" class="py-8 text-center text-slate-500">' + (hist.cargado || filas.length ? "No hay cotizaciones que coincidan." : "Aún no hay cotizaciones. Haga clic en «Guardar Cotización».") + "</td></tr>"; return;
    }
    tb.innerHTML = visibles.map(function (f) {
      var acc = (f.estado === "guardada" && f.code) ? '<button type="button" data-act="get" data-code="' + escapeHtml(f.code) + '" class="font-bold text-tsf-magenta hover:underline">Abrir</button>' : f.local ? '<button type="button" data-act="open" data-code="' + escapeHtml(f.code) + '" class="font-bold text-tsf-magenta hover:underline">Abrir</button>' +
        (f.estado === "rechazada" ? ' <button type="button" data-act="del" data-code="' + escapeHtml(f.code) + '" class="font-bold text-asc-red hover:underline">Quitar</button>' : "") : '<span class="text-slate-300">—</span>';
      return '<tr class="hover:bg-slate-50"><td class="py-2.5 px-3 font-extrabold text-asc-navy">' + escapeHtml(f.code || "(sin código)") + '</td>' +
        '<td class="py-2.5 px-3 text-slate-500">' + escapeHtml(f.date || "") + '</td>' +
        '<td class="py-2.5 px-3"><p class="font-bold text-slate-900">' + escapeHtml(f.client || "—") + '</p></td>' +
        '<td class="py-2.5 px-3 font-medium text-slate-700">' + (f.units ? escapeHtml(f.units + " unid.") : "—") + '</td>' +
        '<td class="py-2.5 px-3"><p class="font-semibold text-slate-800">' + escapeHtml(sesion.displayName || sesion.workerCode || "") + '</p><p class="text-[11px] text-slate-400 truncate max-w-[160px]">' + escapeHtml(f.branch || "") + '</p></td>' +
        '<td class="py-2.5 px-3 text-right tabular-nums font-bold text-asc-navy">' + (f.principal ? formatMoney(f.principal, true, f.currency) : "—") + '</td>' +
        '<td class="py-2.5 px-3 text-center"><span title="' + escapeHtml(f.error || (f.version ? "Versión " + f.version : "")) + '" class="px-2 py-0.5 rounded-full text-[10px] font-bold border ' + CLASE[f.estado] + '">' +
        ETIQUETA[f.estado] + (f.version ? " · v" + f.version : "") + '</span></td><td class="py-2.5 px-3 text-center space-x-2">' + acc + '</td></tr>';
    }).join("");
  }
  // ---- reabrir y editar una cotizacion guardada (quote.get) ------------------------------------------------------------
  var abriendo = false;
  async function leerGuardada(code) {
    var partes = [], meta = null, i = 0;
    do {
      var r = await comando("quote.get", { code: code, part: i }, null, 40000);
      if (r.estado === "pendiente") { throw new Error("pendiente"); }
      if (r.estado !== "done") { throw new Error("rechazo:" + (r.mensaje || r.codigo || r.estado)); }
      if (!r.resultado || r.resultado.purgado) { throw new Error("expirado"); }
      meta = r.resultado; partes.push(meta.data); i++;
    } while (i < meta.parts);
    var bin = atob(partes.join("")), bytes = new Uint8Array(bin.length);
    for (var j = 0; j < bin.length; j++) { bytes[j] = bin.charCodeAt(j); }
    if (window.crypto && crypto.subtle) {                // integridad: lo ensamblado debe coincidir con lo que AWS leyo
      var h = Array.prototype.map.call(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), function (b) { return ("0" + b.toString(16)).slice(-2); }).join("");
      if (h !== meta.sha) { throw new Error("cambio"); }
    }
    return { doc: JSON.parse(new TextDecoder("utf-8").decode(bytes)), meta: meta };
  }
  function poner(id, v) { var x = $(id); if (x && v !== undefined && v !== null) { x.value = v; } }
  function cargarEnFormulario(doc, meta) {
    var P = doc.params || {}, C = doc.client || {};
    var q = { code: doc.code, date: doc.date, commercialStatus: OPCION[doc.commercial_status] || "Borrador", branch: doc.branch || $("storeBranchSelect").value,
              executive: sesion.displayName || sesion.workerCode, sellerCode: sesion.workerCode, ruc: C.doc, client: C.name, sector: C.sector, contact: C.contact, phone: C.phone, email: C.email,
              operationType: doc.operation_type, currency: doc.currency, downPct: doc.down_pct, resPct: doc.residual_pct, tea: doc.tea, term: doc.term,
              assets: doc.assets.map(function (a, i) { return { id: i + 1, model: a[0], bodyType: a[1], spec: a[2], qty: a[3], unitPrice: a[4] }; }) };
    state.savedQuotes = state.savedQuotes.filter(function (x) { return x.code !== q.code; }); state.savedQuotes.push(q);      // solo memoria
    poner("assetPriceModeSelect", P.asset_price_mode);
    loadSavedQuote(q.code);
    [["assetInsuranceRateInput", "asset_insurance_rate"], ["insuranceEmissionPctInput", "insurance_emission_pct"], ["gpsBillingTypeSelect", "gps_billing_type"], ["gpsUnitCostInput", "gps_unit_cost"],
     ["gpsCoverageSelect", "gps_coverage"], ["periodicitySelect", "periodicity"], ["dayBaseSelect", "day_base"], ["startDateInput", "start_date"], ["graceTotalInput", "grace_total"],
     ["gracePartialInput", "grace_partial"], ["graceOrderSelect", "grace_order"], ["structuringFeePctInput", "structuring_fee_pct"], ["monthlyFeeInput", "monthly_fee"]
    ].forEach(function (m) { poner(m[0], P[m[1]]); });
    if (P.first_due_date) { poner("firstDueDateInput", P.first_due_date); } else { autoAdjustFirstDueDate(); }
    state.prepayments = (P.prepayments || []).map(function (p, i) { return { id: i + 1, period: p[0], amount: p[1], mode: p[2] === "t" ? "reduce_term" : "reduce_installment" }; });
    state.nextPrepaymentId = state.prepayments.length + 1; renderPrepaymentsList();
    recalculateAssetsAndSync();
    poner("amountInput", P.amount); poner("simAssetInsuranceInput", P.sim_asset_insurance); poner("simGpsMonthlyInput", P.sim_gps_monthly);
    recalculate(); syncHeaderMeta();
    edicion = { code: doc.code, version: meta.v, editable: !!meta.ed }; state.codeEdited = true;
    if (!meta.ed) { showToast("Esta cotización ya está en evaluación: puede consultarla, pero AWS no aceptará cambios.", "info"); }
    else if (meta.pv !== appConfig.version) { showToast("Se calculó con las políticas " + meta.pv + "; al guardar se recalculará con las vigentes (" + appConfig.version + ") y quedará una versión nueva.", "info"); }
    else { showToast("Cotización " + doc.code + " abierta desde AWS (versión " + meta.v + "). Al guardar se crea la versión " + (meta.v + 1) + ".", "success"); }
  }
  window.abrirGuardada = async function (code) {
    if (!sesion || sesion.role !== "worker" || abriendo) { return; }
    var k = porCodigo[code]; if (k && envios[k] && activo(envios[k])) { showToast("Hay un envío en curso de " + code + "; espere a que AWS responda.", "info"); return; }
    abriendo = true; showToast("Consultando " + code + " en AWS…", "info");
    var g0 = gen;
    try { var x = await leerGuardada(code); if (g0 !== gen) { return; } cargarEnFormulario(x.doc, x.meta); }
    catch (err) {
      if (silencio(err)) { return; }
      var m = err.message || ""; showToast(m === "pendiente" ? "AWS aún no responde; vuelva a intentarlo en unos segundos." : m === "cambio" ? "La cotización cambió mientras se leía; vuelva a abrirla." : m === "expirado" ? "El resultado expiró en el servidor; vuelva a abrirla." :
        m === "sesion" ? "Sesión caducada." : /^envio_/.test(m) ? "El servidor aún no admite abrir cotizaciones (" + m.slice(6) + ")." : m.indexOf("rechazo:") === 0 ? "AWS no pudo abrirla: " + m.slice(8) : "No se pudo abrir la cotización.", "warning");
    }
    abriendo = false;
  };
  document.addEventListener("click", function (ev) {
    var b = ev.target && ev.target.closest ? ev.target.closest('button[data-act="get"]') : null;
    if (b) { window.abrirGuardada(b.getAttribute("data-code")); }
  });
  var nuevaOriginal = window.createNewQuote;
  window.createNewQuote = function () { edicion = null; return nuevaOriginal.apply(this, arguments); };
  window.renderSavedQuotesList = function () { if (sesion) { pintar(); } };

  // ---- guardar ------------------------------------------------------------------------------------------------------
  var guardarOriginal = window.saveAndSyncQuote;
  window.saveAndSyncQuote = async function () {
    if (!sesion) { return guardarOriginal.apply(this, arguments); }
    if (sesion.role !== "worker") { showToast("Las cotizaciones las registra el asesor de Santa Clara; TOTAL las evalúa.", "info"); return; }
    recalculate();
    var obj = collectQuote();
    if (validateQuoteForSave(obj).length) { return guardarOriginal.apply(this, arguments); }   // mismos avisos de siempre
    var cuerpo = payloadCotizacion(obj), sinBase = JSON.parse(JSON.stringify(cuerpo)); delete sinBase.base_version; var huella = JSON.stringify(sinBase);
    if (new Blob([JSON.stringify(cuerpo)]).size > 8000) { showToast("La cotización es demasiado grande para enviarse (reduzca la flota o los prepagos).", "warning"); return; }
    // Misma cotizacion y mismo contenido => misma clave (reintento seguro: nunca duplica). Contenido distinto, o rechazo previo => clave nueva.
    var k = porCodigo[obj.code], e = k && envios[k];
    if (e && e.huella === huella && e.estado === "guardada") { showToast("La cotización " + obj.code + " ya está guardada sin cambios (versión " + ((e.resultado || {}).version || "?") + ").", "info"); return; }
    if (e && e.huella === huella && activo(e)) { showToast("La cotización " + obj.code + " ya está en curso; se está actualizando su estado.", "info"); vigilar(); return; }
    await guardarOriginal.apply(this, arguments);                       // conserva el borrador en memoria y sus avisos
    var clave = uuid(); e = envios[clave] = { clave: clave, code: obj.code, huella: huella, cuerpo: cuerpo, id: null, estado: "pendiente", resultado: null, error: "" }; porCodigo[obj.code] = clave;
    try {
      var g0 = gen, s = await encolar("quote.save", cuerpo, clave); if (g0 !== gen) { return; } aplicar(e, s);
      showToast("Enviando " + obj.code + " a AWS: pendiente de proceso…", "info");
    } catch (err) {
      if (silencio(err)) { return; }
      if (err.message === "sesion") { e.error = "sesión caducada"; showToast("La sesión caducó: ingrese de nuevo para enviar.", "warning"); }
      else { e.error = "sin conexión; se reintentará"; showToast("Sin conexión con el puente: la cotización queda pendiente y se reintentará sola, sin duplicarse.", "warning"); }
    }
    pintar(); vigilar();
  };
  // ---- sin persistencia local de datos personales ni de cotizaciones: solo memoria de la pestana ------------------------
  try { localStorage.removeItem(STORAGE_KEY); localStorage.removeItem(PREFE_KEY); } catch (e) {}
  try { sessionStorage.clear(); } catch (e) {}
  window.loadQuotesFromStorage = function () { return []; };
  window.persistQuotes = function () {};
  var prefeMem = [];
  window.readPrefeQueue = function () { return prefeMem; };
  window.writePrefeQueue = function () {};
  if (window.PORTAL_EXTERNO) {          // portal externo: un solo acceso (Santa Clara)
    document.addEventListener("DOMContentLoaded", function () { if (typeof selectPortalRole === "function") { selectPortalRole("seller"); } });
  }
  prepararFormulario();
})();
