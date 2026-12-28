/* Delegacion de eventos SIN eval ni atributos on*: el HTML original usaba onclick="fn(args)" en linea; la CSP del portal externo
 * (script-src 'self') los bloquea. La construccion cambia onclick/onchange/oninput/onsubmit por data-on-<evento> y este
 * archivo ejecuta SOLO llamadas a funciones globales permitidas, con argumentos literales (numero, 'texto'), this, this.value, event. */
(function () {
  "use strict";
  var PERMITIDAS = ["addAssetRow", "addPrepaymentRow", "autoAdjustFirstDueDate", "cargarMasHistorial", "createNewQuote", "exportToCSV", "hideToast", "logoutPortal", "printProposal", "recalculate", "recalculateAssetsAndSync", "refrescarHistorial", "removeAssetRow", "removePrepayment", "renderSavedQuotesList", "saveAndSyncQuote", "setCurrency", "setOperationType", "submitPortalLogin", "switchTab", "syncAndGoToSimulator", "syncFromTab1Values", "syncHeaderMeta", "toggleGpsBillingMode", "togglePortalPassword", "updateAsset", "updatePrepayment"];
  var EVENTOS = ["click", "change", "input", "submit"];
  function partir(s, sep) {                       // divide por `sep` fuera de comillas simples
    var out = [], cur = "", q = false, i, c;
    for (i = 0; i < s.length; i++) {
      c = s.charAt(i);
      if (c === "\\" && q) { cur += c + s.charAt(++i); continue; }
      if (c === "'") { q = !q; }
      if (c === sep && !q) { out.push(cur); cur = ""; } else { cur += c; }
    }
    out.push(cur); return out;
  }
  function valor(t, el, ev) {
    t = t.trim();
    if (t === "this") { return el; }
    if (t === "this.value") { return el.value; }
    if (t === "this.checked") { return el.checked; }
    if (t === "event") { return ev; }
    if (/^-?\d+(\.\d+)?$/.test(t)) { return Number(t); }
    if (/^'(?:[^'\\]|\\.)*'$/.test(t)) { return t.slice(1, -1).replace(/\\(.)/g, "$1"); }
    if (t === "true") { return true; } if (t === "false") { return false; }
    throw new Error("argumento no permitido");
  }
  function ejecutar(codigo, el, ev) {
    partir(codigo, ";").forEach(function (sentencia) {
      sentencia = sentencia.trim(); if (!sentencia) { return; }
      var m = /^([A-Za-z_$][\w$]*)\(([\s\S]*)\)$/.exec(sentencia);
      if (!m || PERMITIDAS.indexOf(m[1]) < 0 || typeof window[m[1]] !== "function") { console.error("manejador no permitido:", sentencia); return; }
      var args;
      try { args = m[2].trim() === "" ? [] : partir(m[2], ",").map(function (a) { return valor(a, el, ev); }); }
      catch (e) { console.error("manejador rechazado:", sentencia); return; }
      window[m[1]].apply(el, args);
    });
  }
  EVENTOS.forEach(function (tipo) {
    document.addEventListener(tipo, function (ev) {
      var attr = "data-on-" + tipo;
      for (var el = ev.target; el && el.nodeType === 1; el = el.parentNode) {
        if (el.hasAttribute(attr)) { ejecutar(el.getAttribute(attr), el, ev); }
      }
    });
  });
})();
