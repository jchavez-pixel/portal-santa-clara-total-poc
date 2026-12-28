window.PORTAL_EXTERNO = true;
/* Integracion del portal de referencia con el puente (Supabase -> AWS). Se carga DESPUES del script original.
 * Sustituye SOLO: acceso (Supabase Auth + system.ping) y guardado de cotizacion (quote.save).
 * No toca el motor financiero (recalculate, buildSchedule, ...). Token solo en memoria: nunca en localStorage.
 * Requiere window.SUPERVISOR_CONFIG.SUPABASE_PUBLISHABLE_KEY (config.js, igual que los demas pilotos). */
(function () {
  "use strict";
  var BASE = "https://jlcwxjstxpzrhjgokfwj.supabase.co", DOMINIO = "@accesos.totalsf.com.pe";
  var sesion = null;        // { token, role, company, workerCode, displayName }
  var uuid = function () { if (crypto.randomUUID) { return crypto.randomUUID(); } var b = crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128; var h = Array.prototype.map.call(b, function (x) { return ("0" + x.toString(16)).slice(-2); }).join(""); return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20); };
  var $ = function (id) { return document.getElementById(id); };
  var esperar = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

  function api(method, path, body, prefer, token) {
    var h = { "apikey": (window.SUPERVISOR_CONFIG || {}).SUPABASE_PUBLISHABLE_KEY || "", "Content-Type": "application/json" };
    if (token || (sesion && sesion.token)) { h["Authorization"] = "Bearer " + (token || sesion.token); }
    if (prefer) { h["Prefer"] = prefer; }
    return fetch(BASE + path, { method: method, headers: h, body: body ? JSON.stringify(body) : undefined, credentials: "omit", cache: "no-store" })
      .then(function (r) { return r.text().then(function (t) { var j = null; try { j = t ? JSON.parse(t) : null; } catch (e) { j = null; } return { status: r.status, body: j }; }); });
  }

  // Envia un comando y espera su resultado (AWS lo procesa). Devuelve {estado, resultado, codigo, mensaje}.
  async function comando(tipo, payload, clave, tope) {
    var r = await api("POST", "/rest/v1/bridge_commands?select=id,requester_id", { idempotency_key: clave || uuid(), command_type: tipo, payload: payload }, "return=representation");
    if (r.status === 401) { throw new Error("sesion"); }
    if (r.status === 409) { return { estado: "duplicado" }; }
    if (r.status !== 201) { throw new Error("envio_" + r.status); }
    var id = r.body[0].id, fin = Date.now() + (tope || 30000);
    while (Date.now() < fin) {
      await esperar(1500);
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
    } catch (err) {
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
  var salirOriginal = window.logoutPortal;
  window.logoutPortal = function () {
    var t = sesion && sesion.token; sesion = null;
    if (t) { api("POST", "/auth/v1/logout?scope=local", null, null, t).catch(function () {}); }
    ["executiveInput", "sellerCodeInput"].forEach(function (i) { var x = $(i); if (x) { x.readOnly = false; } });
    return salirOriginal.apply(this, arguments);
  };
  window.submitPortalLogin = iniciar;
  var enterOriginal = window.enterPortal;      // aplicar identidad tambien en el re-ingreso
  window.enterPortal = function (role) { var r = enterOriginal.apply(this, arguments); aplicarIdentidad(); return r; };

  // ---- persistencia de cotizaciones ---------------------------------------------------------------------------
  var ESTADO = { "Borrador": "borrador", "Enviada al Cliente": "enviada" };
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
      rep: { principal: s.principal || 0, installment: s.regularInstallment || 0, tcea: s.tcea || 0 }   // informativo: AWS NO lo usa
    };
  }
  if (window.__PRUEBA_PORTAL__) { window.__payloadCotizacion = payloadCotizacion; }   // solo para pruebas automaticas
  var guardarOriginal = window.saveAndSyncQuote;
  window.saveAndSyncQuote = async function () {
    if (!sesion) { return guardarOriginal.apply(this, arguments); }
    if (sesion.role !== "worker") { showToast("Las cotizaciones las registra el asesor de Santa Clara; TOTAL las evalúa.", "info"); return; }
    recalculate();
    var obj = collectQuote();
    if (validateQuoteForSave(obj).length) { return guardarOriginal.apply(this, arguments); }   // mismos avisos de siempre
    var cuerpo = payloadCotizacion(obj);
    if (new Blob([JSON.stringify(cuerpo)]).size > 8000) { showToast("La cotización es demasiado grande para enviarse (reduzca la flota o los prepagos).", "warning"); return; }
    await guardarOriginal.apply(this, arguments);                       // conserva el guardado local y sus avisos
    var q = state.savedQuotes.find(function (x) { return x.code === obj.code; }); if (!q) { return; }
    try {
      showToast("Enviando " + obj.code + " a AWS…", "info");
      var r = await comando("quote.save", cuerpo, null, 40000);
      if (r.estado === "done") {
        var c = r.resultado.calc; q.remoteStatus = "Sincronizado"; q.remoteError = ""; q.syncedAt = Date.now(); q.serverVersion = r.resultado.version; q.serverSha = r.resultado.sha256;
        q.serverCalc = c; q.engineVersion = r.resultado.engine_version; q.policyVersion = r.resultado.policy_version;
        var dif = r.resultado.calc_match === false;
        showToast("Cotización " + obj.code + " guardada en AWS (versión " + r.resultado.version + (r.resultado.replayed ? ", sin cambios" : "") + "). Cuota calculada por AWS: " + c.installment.toFixed(2) + " · TCEA " + c.tcea.toFixed(2) + "%" + (dif ? " — DIFERENCIA con lo mostrado en pantalla: prevalece el cálculo de AWS." : "."), dif ? "warning" : "success");
      }
      else if (r.estado === "rejected" || r.estado === "failed") { q.remoteStatus = "Rechazado"; q.remoteError = (r.codigo || "") + " " + (r.mensaje || ""); showToast("AWS rechazó la cotización: " + q.remoteError, "warning"); }
      else { q.remoteStatus = "Pendiente de envío"; q.remoteError = "AWS no respondió; el comando queda en cola"; showToast("AWS no respondió a tiempo; la cotización queda pendiente de confirmación.", "info"); }
    } catch (err) {
      q.remoteStatus = "Pendiente de envío"; q.remoteError = err.message === "sesion" ? "sesión caducada" : "sin conexión";
      showToast(err.message === "sesion" ? "La sesión caducó: ingrese de nuevo para sincronizar." : "Sin conexión: guardada solo en este equipo.", "warning");
    }
    persistQuotes(); renderSavedQuotesList(); updateRemoteUI(); renderTotalDashboard();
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
