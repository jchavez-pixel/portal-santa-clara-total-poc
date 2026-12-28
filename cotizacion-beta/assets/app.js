if (!window.POLITICAS_PILOTO) { throw new Error('Faltan las politicas del piloto (assets/politicas-piloto.js)'); }

    const _meta = n => (document.querySelector(`meta[name="${n}"]`) || {}).content || '';
    const CSRF = _meta('csrf').startsWith('__') ? '' : _meta('csrf');
    const USUARIO = '';
    // Los datos locales quedan separados por usuario del portal (equipos compartidos)
    const STORAGE_KEY   = 'tsf_isuzu_asc_quotes_v5:' + USUARIO;
    const SP_CONFIG_KEY = 'tsf_isuzu_asc_sp_v5:' + USUARIO;
    const CFG_CACHE_KEY = 'tsf_isuzu_asc_cfgcache_v5';      // últimas políticas del servidor (no secretas)
    const CURRENCY_SYMBOLS = { PEN: 'S/', USD: 'US$' };

    const DEFAULT_CONFIG = {
      version: window.POLITICAS_PILOTO.version,
      companyName: 'TOTAL SERVICIOS FINANCIEROS S.A.',
      channelName: 'ALMACENES SANTA CLARA',
      quotePrefix: window.POLITICAS_PILOTO.quote_prefix,
      validityDays: 15,
      retentionDays: 7,
      policies: { ...window.POLITICAS_PILOTO.policies },
      tax: { ...window.POLITICAS_PILOTO.tax },
      catalogs: {
        branches: [
          'Sede Ate — Av. Nicolás Ayllón (Carretera Central)',
          'Sede San Luis — Av. Nicolás Arriola',
          'Sede Lima Norte — Av. Alfredo Mendiola (S.M.P.)',
          'Sede Surquillo — Av. Angamos Este',
          'Sede Santa Clara Pickup — Av. Las Torres',
          'Sede Huancayo / Centro — Av. Vienrich',
          'Sede Trujillo — Región Norte',
          'Sede Arequipa — Región Sur'
        ],
        isuzuModels: [
          'Isuzu NLR 3.5 Ton (Serie N)',
          'Isuzu NMR 4.0 Ton (Serie N)',
          'Isuzu NPR 5.0 Ton (Serie N)',
          'Isuzu NQR 6.5 Ton (Serie N)',
          'Isuzu FRR 8.0 Ton (Serie F)',
          'Isuzu FSR 10.0 Ton (Serie F)',
          'Isuzu FTR 12.0 Ton (Serie F)',
          'Isuzu FVR 15.0 Ton (Serie F)',
          'Isuzu FVZ 20.0 Ton 6x4 (Serie F)',
          'Isuzu D-Max Pick-up 4x4'
        ],
        bodyTypes: [
          'Chasis Cabinado',
          'Furgón Cerrado Seco',
          'Furgón Isotérmico / Refrigerado',
          'Baranda Rebatible / Plataforma',
          'Volquete Tolva',
          'Cisterna / Tanque',
          'Grúa Plataforma / Auxilio',
          'Pick-up Doble Cabina'
        ]
      },
      legalNotes: window.POLITICAS_PILOTO.legal_notes.join('\n')
    };

    let serverSync = false;      // el servidor tiene la sincronización remota activa
    let syncing = false;
    let adminTimer = null;
    let appConfig = JSON.parse(JSON.stringify(DEFAULT_CONFIG));   // se reemplaza al iniciar (loadConfig)
    let remoteConfig = loadRemoteConfig();

    let state = {
      activeTab: 1,
      currency: 'USD',
      operationType: 'leasing',
      hasPolicyViolation: false,
      assets: [
        { id: 1, model: "Isuzu NPR 5.0 Ton (Serie N)", bodyType: "Furgón Cerrado Seco", spec: "Unidad de prueba A", qty: 2, unitPrice: 40000 },
        { id: 2, model: "Isuzu FTR 12.0 Ton (Serie F)", bodyType: "Baranda Rebatible / Plataforma", spec: "Unidad de prueba B", qty: 1, unitPrice: 60000 }
      ],
      nextAssetId: 3,
      assetTotals: { totalUnits: 3, totalNet: 140000, totalIgv: 25200.0, totalGross: 165200.0, monthlyInsuranceNet: 140.42, monthlyGpsNet: 60.0, upfrontGpsNet: 0 },
      prepayments: [],
      nextPrepaymentId: 1,
      savedQuotes: [],
      baseSchedule: [],
      lastSchedule: [],
      lastTotals: {},
      lastSummary: {}
    };

    // ---------------------------------------------------------------- saneamiento
    const CTRL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
    function cleanText(v, max = 160) {
      return String(v == null ? '' : v).replace(CTRL_RE, '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
    }
    // Evita que Excel interprete =, +, -, @ al inicio como fórmula (se permiten teléfonos/números puros)
    function noFormula(s) {
      return /^[=+\-@\t\r]/.test(s) && !/^[+\-]?[0-9][0-9()\s\-]*$/.test(s) ? "'" + s : s;
    }
    const safe = (v, max) => noFormula(cleanText(v, max));
    const num = v => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
    function validDoc(s) {
      if (/^\d{8}$/.test(s)) return true;                                   // DNI
      if (!/^(10|15|16|17|20)\d{9}$/.test(s)) return false;                 // RUC
      const w = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
      let sum = 0; for (let i = 0; i < 10; i++) sum += w[i] * Number(s[i]);
      let c = 11 - (sum % 11); if (c === 10) c = 0; if (c === 11) c = 1;
      return c === Number(s[10]);
    }
    function csvCell(v) { return '"' + safe(v, 500).replace(/"/g, '""') + '"'; }

    function sanitizeAssets(arr) {
      if (!Array.isArray(arr)) return [];
      return arr.slice(0, 50).map((a, i) => ({
        id: Math.max(1, parseInt(a && a.id, 10) || (i + 1)),
        model: cleanText(a && a.model, 80), bodyType: cleanText(a && a.bodyType, 80), spec: cleanText(a && a.spec, 120),
        qty: Math.min(500, Math.max(1, parseInt(a && a.qty, 10) || 1)),
        unitPrice: Math.min(1e8, Math.max(0, parseFloat(a && a.unitPrice) || 0))
      }));
    }
    const SCHEDULE_NUM = ['period', 'days', 'startBalance', 'amortization', 'interest', 'prepayment', 'segGps', 'feePeriod', 'igv', 'totalInstallment', 'endBalance', 'aB', 'aS', 'aG', 'iB', 'iS', 'iG'];
    function sanitizeSchedule(arr) {
      if (!Array.isArray(arr)) return [];
      return arr.slice(0, 400).map(r => {
        const o = { dueDate: cleanText(r && r.dueDate, 10), periodType: cleanText(r && r.periodType, 40) };
        SCHEDULE_NUM.forEach(k => { o[k] = Math.round(num(r && r[k]) * 100) / 100; });
        return o;
      });
    }
    // Todo lo leído de localStorage / JSON se trata como no confiable
    function sanitizeQuote(q) {
      if (!q || typeof q !== 'object') return null;
      const o = {
        code: cleanText(q.code, 60), date: cleanText(q.date, 10), commercialStatus: cleanText(q.commercialStatus, 40),
        branch: cleanText(q.branch, 120), executive: cleanText(q.executive, 120), sellerCode: cleanText(q.sellerCode, 30),
        ruc: cleanText(q.ruc, 11), client: cleanText(q.client, 160), sector: cleanText(q.sector, 120),
        contact: cleanText(q.contact, 120), phone: cleanText(q.phone, 20), email: cleanText(q.email, 254),
        operationType: q.operationType === 'credito' ? 'credito' : 'leasing', currency: q.currency === 'PEN' ? 'PEN' : 'USD',
        totalUnits: num(q.totalUnits), fleetSummary: cleanText(q.fleetSummary, 1000), assetNet: num(q.assetNet),
        downPct: num(q.downPct), resPct: num(q.resPct), principal: num(q.principal), installment: num(q.installment),
        tea: num(q.tea), tcea: num(q.tcea), term: num(q.term),
        assets: sanitizeAssets(q.assets), schedule: sanitizeSchedule(q.schedule),
        remoteStatus: ['Sincronizado', 'Rechazado'].includes(q.remoteStatus) ? q.remoteStatus : 'Pendiente de envío',
        remoteError: cleanText(q.remoteError, 200), syncedAt: num(q.syncedAt), minimal: Boolean(q.minimal)
      };
      return o.code ? o : null;
    }
    function loadQuotesFromStorage() {
      try {
        const arr = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
        return Array.isArray(arr) ? arr.map(sanitizeQuote).filter(Boolean) : [];
      } catch (e) { return []; }
    }
    function persistQuotes() {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state.savedQuotes)); }
      catch (e) { showToast('No se pudo guardar en el navegador (almacenamiento lleno o bloqueado).', 'warning'); }
      document.getElementById('savedCountBadge').textContent = state.savedQuotes.length;
    }
    function newQuoteCode() {
      const d = new Date(), p = n => String(n).padStart(2, '0');
      const r = Array.from(crypto.getRandomValues(new Uint8Array(3)), b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
      return `${appConfig.quotePrefix}${String(d.getFullYear()).slice(2)}${p(d.getMonth() + 1)}${p(d.getDate())}-${r}`;
    }

    // ---------------------------------------------------------------- retención de datos locales
    function minimizeQuote(q) {            // tras confirmar el envío: se borra el dato personal y el detalle
      delete q.schedule; delete q.assets; q.contact = ''; q.phone = ''; q.email = ''; q.minimal = true;
    }
    function purgeExpired() {
      const dias = Number(appConfig.retentionDays);
      if (!Number.isFinite(dias)) return;
      const limite = Date.now() - dias * 86400000;
      const antes = state.savedQuotes.length;
      state.savedQuotes = state.savedQuotes.filter(q => !(q.remoteStatus === 'Sincronizado' && q.syncedAt && q.syncedAt < limite));
      if (state.savedQuotes.length !== antes) persistQuotes();
    }

    function loadRemoteConfig() { return { listName: '', autoSync: false }; }

    function updateRemoteUI() { /* no disponible en el portal externo */ }

    function buildRemotePayload(q) {
      const sched = sanitizeSchedule(q.schedule || []);
      return {
        Title: safe(q.code, 60),
        FechaEmision: cleanText(q.date, 10),
        EstadoComercial: safe(q.commercialStatus, 40),
        Campana: 'Isuzu - Almacenes Santa Clara',
        Concesionario: 'Almacenes Santa Clara',
        SedeASC: safe(q.branch, 120),
        AsesorASC: safe(q.executive, 120),
        CodigoAsesor: safe(q.sellerCode, 30),
        ClienteRUC: cleanText(q.ruc, 11),
        ClienteRazonSocial: safe(q.client, 160),
        ClienteRubro: safe(q.sector, 120),
        ClienteContacto: safe(q.contact, 120),
        ClienteTelefono: cleanText(q.phone, 20),
        ClienteEmail: cleanText(q.email, 254),
        ProductoTSF: q.operationType === 'leasing' ? 'Leasing Financiero' : 'Crédito Directo',
        Moneda: q.currency === 'PEN' ? 'PEN' : 'USD',
        CantidadUnidadesIsuzu: num(q.totalUnits),
        DetalleFlotaIsuzu: safe(q.fleetSummary, 1000),
        ValorFlotaNeto: num(q.assetNet),
        CuotaInicialPct: num(q.downPct),
        CapitalFinanciado: num(q.principal),
        OpcionCompraPct: num(q.resPct),
        TEA_Pct: num(q.tea),
        TCEA_Pct: Number(num(q.tcea).toFixed(2)),
        PlazoMeses: num(q.term),
        CuotaOrdinariaConIGV: Number(num(q.installment).toFixed(2)),
        FlotaJSON: JSON.stringify(sanitizeAssets(q.assets || [])),
        CronogramaJSON: JSON.stringify(sched)
      };
    }

    // Validación previa al guardado (el servidor vuelve a validar todo)
    function validateQuoteForSave(o) {
      const e = [];
      if (!/^[A-Za-z0-9][A-Za-z0-9\-_.]{2,59}$/.test(o.code)) e.push('N° de cotización: use letras, números, guion o punto (3–60).');
      if (!validDoc(o.ruc)) e.push('RUC (11 dígitos, con dígito verificador válido) o DNI (8 dígitos) no válido.');
      if (!o.client) e.push('Falta la razón social / nombre del cliente.');
      if (!o.executive) e.push('Falta el nombre del asesor.');
      if (o.phone && !/^[0-9+()\-\s]{6,20}$/.test(o.phone)) e.push('Teléfono no válido.');
      if (o.email && !/^[^@\s<>]{1,64}@[^@\s<>]{1,200}\.[A-Za-z]{2,}$/.test(o.email)) e.push('Correo no válido.');
      return e;
    }





    // POST al backend del portal (CSRF + cookie de sesión). El JSON viaja en el campo "payload".

    // Devuelve {ok, rechazado, detalle}. ok=true SOLO si el servidor confirmó (el servidor exige 200/201 del flujo).
    async function pushQuoteToRemote(q) { /* no disponible en el portal externo */ }
    function applyPushResult(q, r) { /* no disponible en el portal externo */ }



    function loadConfig() {
      try {                                         // últimas políticas del servidor (uso sin red)
        /* sin cache local de configuracion en el portal externo */
      } catch (e) {}
      return JSON.parse(JSON.stringify(DEFAULT_CONFIG));
    }

    // Valida y limita TODA configuración (servidor, archivo importado, caché)
    function normalizeConfig(raw) {
      const d = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
      if (!raw || typeof raw !== 'object') return d;
      const n = (v, def, lo, hi) => { v = Number(v); return Number.isFinite(v) && v >= lo && v <= hi ? v : def; };
      const list = (v, def) => { const a = Array.isArray(v) ? v.map(x => cleanText(x, 120)).filter(Boolean).slice(0, 60) : []; return a.length ? a : def; };
      const p = raw.policies || {}, t = raw.tax || {}, c = raw.catalogs || {}, dp = d.policies;
      const out = {
        version: cleanText(raw.version || d.version, 40),
        companyName: cleanText(raw.companyName || d.companyName, 80),
        channelName: cleanText(raw.channelName || d.channelName, 80),
        quotePrefix: cleanText(raw.quotePrefix || d.quotePrefix, 30),
        validityDays: n(raw.validityDays, d.validityDays, 1, 120),
        retentionDays: n(raw.retentionDays, d.retentionDays, 0, 90),
        policies: {
          teaMinUSD: n(p.teaMinUSD, dp.teaMinUSD, 0, 100), teaMaxUSD: n(p.teaMaxUSD, dp.teaMaxUSD, 0, 100),
          teaMinPEN: n(p.teaMinPEN, dp.teaMinPEN, 0, 100), teaMaxPEN: n(p.teaMaxPEN, dp.teaMaxPEN, 0, 100),
          minDownPaymentPct: n(p.minDownPaymentPct, dp.minDownPaymentPct, 0, 100),
          minTermMonths: n(p.minTermMonths, dp.minTermMonths, 1, 120), maxTermMonths: n(p.maxTermMonths, dp.maxTermMonths, 1, 120),
          maxGraceInstallments: n(p.maxGraceInstallments, dp.maxGraceInstallments, 0, 24),
          maxResidualPct: n(p.maxResidualPct, dp.maxResidualPct, 0, 100),
          defaultStructuringFeePct: n(p.defaultStructuringFeePct, dp.defaultStructuringFeePct, 0, 10),
          defaultMonthlyFee: n(p.defaultMonthlyFee, dp.defaultMonthlyFee, 0, 1000),
          lockFeesForAdvisors: p.lockFeesForAdvisors !== false
        },
        tax: { igvRatePct: n(t.igvRatePct, d.tax.igvRatePct, 0, 30), creditInterestHasIgv: Boolean(t.creditInterestHasIgv), creditInsuranceHasIgv: Boolean(t.creditInsuranceHasIgv) },
        catalogs: { branches: list(c.branches, d.catalogs.branches), isuzuModels: list(c.isuzuModels, d.catalogs.isuzuModels), bodyTypes: list(c.bodyTypes, d.catalogs.bodyTypes) },
        legalNotes: String(raw.legalNotes == null ? d.legalNotes : raw.legalNotes).replace(CTRL_RE, '').replace(/[<>]/g, '').slice(0, 4000)
      };
      return out;
    }

    async function fetchServerConfig() {
      serverSync = false; appConfig = loadConfig(); aplicarPredeterminados(); applyConfigToUI(); purgeExpired(); renderSavedQuotesList();
    }

    function applyConfigToUI() {
      document.getElementById('hdrChannelName').textContent = appConfig.channelName;
      document.getElementById('propChannelName').textContent = appConfig.channelName;
      document.getElementById('igvColHeader').textContent = `IGV (${appConfig.tax.igvRatePct}%)`;

      const branchSel = document.getElementById('storeBranchSelect');
      const prevBranch = branchSel.value;
      branchSel.innerHTML = appConfig.catalogs.branches.map(b => `<option value="${escapeHtml(b)}">${escapeHtml(b)}</option>`).join('');
      if (prevBranch && appConfig.catalogs.branches.includes(prevBranch)) branchSel.value = prevBranch;

      const lock = appConfig.policies.lockFeesForAdvisors;
      const structInput = document.getElementById('structuringFeePctInput');
      const feeInput = document.getElementById('monthlyFeeInput');
      structInput.readOnly = lock;
      feeInput.readOnly = lock;
      structInput.classList.toggle('input-locked', lock);
      feeInput.classList.toggle('input-locked', lock);
      document.getElementById('feesLockBadge').classList.toggle('hidden', !lock);
      if (lock) {
        structInput.value = appConfig.policies.defaultStructuringFeePct;
        feeInput.value = appConfig.policies.defaultMonthlyFee;
      }

      updatePolicyHints();
      renderAssetsTable();
      recalculateAssetsAndSync();
      recalculate();
    }

    function updatePolicyHints() {
      const p = appConfig.policies;
      const teaMin = state.currency === 'USD' ? p.teaMinUSD : p.teaMinPEN;
      const teaMax = state.currency === 'USD' ? p.teaMaxUSD : p.teaMaxPEN;
      document.getElementById('teaLimitHint').textContent = `Política ${state.currency}: ${teaMin}% - ${teaMax}%`;
      document.getElementById('downPaymentLimitHint').textContent = `Mínimo: ${p.minDownPaymentPct}%`;
      document.getElementById('termLimitHint').textContent = `Rango: ${p.minTermMonths} - ${p.maxTermMonths}m`;
      document.getElementById('graceLimitHint').textContent = `Máx: ${p.maxGraceInstallments} cuotas`;
      document.getElementById('residualLimitHint').textContent = `Máx: ${p.maxResidualPct}%`;
    }






    function formatMoney(val, sym = true, curr = null) {
      const c = curr || state.currency;
      const s = CURRENCY_SYMBOLS[c] || 'US$';
      const f = Number(val || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      return sym ? `${s} ${f}` : f;
    }
    function escapeHtml(str) {
      return String(str == null ? '' : str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }
    function showToast(msg, type = 'success') {
      const b = document.getElementById('toastBanner');
      const map = {
        success: 'bg-emerald-50 border-emerald-200 text-emerald-950',
        info: 'bg-tsf-goldLight border-amber-300 text-slate-900',
        warning: 'bg-asc-redLight border-rose-300 text-rose-950'
      };
      b.className = `mb-5 p-3.5 rounded-xl border text-sm flex items-center justify-between gap-3 shadow-sm no-print ${map[type] || map.info}`;
      document.getElementById('toastText').textContent = msg;
      b.classList.remove('hidden');
      clearTimeout(window._toastTimer);
      window._toastTimer = setTimeout(hideToast, 4500);
    }
    function hideToast() { document.getElementById('toastBanner').classList.add('hidden'); }

    function switchTab(tabNum) {
      document.getElementById('totalDashboard').classList.add('hidden');
      state.activeTab = tabNum;
      [1, 2, 3, 4].forEach(n => {
        document.getElementById(`tabPanel-${n}`).classList.toggle('hidden', n !== tabNum);
        const btn = document.getElementById(`tabBtn-${n}`);
        const badge = btn.querySelector('span:first-child');
        if (n === tabNum) {
          btn.className = 'group flex items-center gap-2 px-4 py-2.5 text-xs sm:text-sm font-bold border-b-2 border-tsf-magenta text-tsf-ink whitespace-nowrap transition';
          badge.className = 'w-5 h-5 rounded-full bg-tsf-magenta text-white text-[11px] font-extrabold flex items-center justify-center';
        } else {
          btn.className = 'group flex items-center gap-2 px-4 py-2.5 text-xs sm:text-sm font-semibold border-b-2 border-transparent text-slate-500 hover:text-tsf-ink whitespace-nowrap transition';
          badge.className = 'w-5 h-5 rounded-full bg-slate-200 text-slate-600 text-[11px] font-bold flex items-center justify-center';
        }
      });
      if (tabNum === 2) recalculate();
      if (tabNum === 3) { recalculate(); renderProposalDocument(); renderSavedQuotesList(); updateRemoteUI(); }
      if (tabNum === 4) renderPrefeTable();
    }

    function syncAndGoToSimulator() { recalculateAssetsAndSync(); syncFromTab1Values(); switchTab(2); }
    function syncHeaderMeta() {
      document.getElementById('headerQuoteBadge').textContent = document.getElementById('quoteCodeInput').value.trim() || 'BORRADOR';
      document.getElementById('headerClientSubtitle').textContent = document.getElementById('clientNameInput').value.trim();
    }
    function setCurrency(curr) {
      state.currency = curr;
      document.getElementById('currencyPrefix').textContent = CURRENCY_SYMBOLS[curr];
      document.getElementById('simCurrencyTag').textContent = curr;
      document.getElementById('btnCurrUSD').className = curr === 'USD' ? 'py-1.5 text-xs font-bold rounded-lg bg-asc-navy text-white shadow-sm' : 'py-1.5 text-xs font-bold rounded-lg text-slate-600';
      document.getElementById('btnCurrPEN').className = curr === 'PEN' ? 'py-1.5 text-xs font-bold rounded-lg bg-asc-navy text-white shadow-sm' : 'py-1.5 text-xs font-bold rounded-lg text-slate-600';
      updatePolicyHints(); renderAssetsTable(); recalculateAssetsAndSync(); recalculate();
    }

    function renderAssetsTable() {
      const tbody = document.getElementById('assetsTableBody');
      const priceMode = document.getElementById('assetPriceModeSelect').value;
      const igvFactor = appConfig.tax.igvRatePct / 100;
      document.getElementById('unitPriceColHeader').textContent = priceMode === 'without_igv' ? 'Valor Unit. (sin IGV)' : 'Precio Unit. (con IGV)';
      tbody.innerHTML = '';

      state.assets.forEach((item, idx) => {
        const qty = Math.max(1, parseInt(item.qty, 10) || 1);
        const inputUnit = Math.max(0, parseFloat(item.unitPrice) || 0);
        const netUnit = priceMode === 'with_igv' ? (inputUnit / (1 + igvFactor)) : inputUnit;
        const netSub = netUnit * qty;
        const igvSub = netSub * igvFactor;
        const grossSub = netSub + igvSub;

        const tr = document.createElement('tr');
        tr.innerHTML = `
          <td class="py-2.5 px-3 text-center font-bold text-slate-400">${idx + 1}</td>
          <td class="py-2.5 px-3"><select data-on-change="updateAsset(${item.id},'model',this.value)" class="w-full px-2 py-1.5 text-xs font-bold text-asc-navy bg-slate-50 border border-slate-200 rounded-lg">${appConfig.catalogs.isuzuModels.map(m => `<option value="${escapeHtml(m)}" ${item.model===m?'selected':''}>${escapeHtml(m)}</option>`).join('')}</select></td>
          <td class="py-2.5 px-3"><select data-on-change="updateAsset(${item.id},'bodyType',this.value)" class="w-full px-2 py-1.5 text-xs font-semibold text-slate-700 bg-slate-50 border border-slate-200 rounded-lg">${appConfig.catalogs.bodyTypes.map(b => `<option value="${escapeHtml(b)}" ${item.bodyType===b?'selected':''}>${escapeHtml(b)}</option>`).join('')}</select></td>
          <td class="py-2.5 px-3"><input type="text" value="${escapeHtml(item.spec)}" data-on-change="updateAsset(${item.id},'spec',this.value)" class="w-full px-2 py-1.5 text-xs font-medium bg-slate-50 border border-slate-200 rounded-lg" /></td>
          <td class="py-2.5 px-3"><input type="number" min="1" value="${qty}" data-on-change="updateAsset(${item.id},'qty',this.value)" class="w-full px-2 py-1.5 text-xs font-bold text-center bg-slate-50 border border-slate-200 rounded-lg" /></td>
          <td class="py-2.5 px-3"><input type="number" min="0" step="100" value="${inputUnit}" data-on-change="updateAsset(${item.id},'unitPrice',this.value)" class="w-full px-2 py-1.5 text-xs font-bold text-right bg-slate-50 border border-slate-200 rounded-lg" /></td>
          <td class="py-2.5 px-3 text-right tabular-nums font-semibold">${formatMoney(netSub, false)}</td>
          <td class="py-2.5 px-3 text-right tabular-nums text-slate-500">${formatMoney(igvSub, false)}</td>
          <td class="py-2.5 px-3 text-right tabular-nums font-extrabold text-asc-navy bg-tsf-goldLight/40">${formatMoney(grossSub, false)}</td>
          <td class="py-2.5 px-3 text-center"><button type="button" data-on-click="removeAssetRow(${item.id})" class="text-slate-400 hover:text-asc-red font-bold ${state.assets.length<=1?'opacity-20 pointer-events-none':''}">✕</button></td>
        `;
        tbody.appendChild(tr);
      });
    }

    function addAssetRow() {
      state.assets.push({ id: state.nextAssetId++, model: appConfig.catalogs.isuzuModels[0] || 'Isuzu NPR', bodyType: appConfig.catalogs.bodyTypes[0] || 'Chasis Cabinado', spec: window.POLITICAS_PILOTO.fleet[0][2], qty: 1, unitPrice: window.POLITICAS_PILOTO.fleet[0][4] });
      renderAssetsTable(); recalculateAssetsAndSync();
    }
    function updateAsset(id, field, val) {
      const t = state.assets.find(a => a.id === id);
      if (!t) return;
      t[field] = field === 'qty' ? Math.max(1, parseInt(val, 10) || 1) : (field === 'unitPrice' ? Math.max(0, parseFloat(val) || 0) : val);
      renderAssetsTable(); recalculateAssetsAndSync();
    }
    function removeAssetRow(id) {
      if (state.assets.length <= 1) return;
      state.assets = state.assets.filter(a => a.id !== id);
      renderAssetsTable(); recalculateAssetsAndSync();
    }

    function toggleGpsBillingMode() {
      const isUpfront = document.getElementById('gpsBillingTypeSelect').value === 'upfront';
      document.getElementById('gpsCostLabel').textContent = isUpfront ? 'Pago Único / Unid.' : 'Costo Mensual / Unid.';
      document.getElementById('gpsCoverageWrapper').classList.toggle('opacity-40', isUpfront);
      document.getElementById('gpsSummaryTitle').textContent = isUpfront ? 'Cargo Único Inicial GPS' : 'Cargo Mensual Neto GPS';
    }

    function recalculateAssetsAndSync() {
      const priceMode = document.getElementById('assetPriceModeSelect').value;
      const igvFactor = appConfig.tax.igvRatePct / 100;
      let totalUnits = 0, totalNet = 0;

      state.assets.forEach(item => {
        const qty = Math.max(1, parseInt(item.qty, 10) || 1);
        const raw = Math.max(0, parseFloat(item.unitPrice) || 0);
        totalUnits += qty;
        totalNet += (priceMode === 'with_igv' ? raw / (1 + igvFactor) : raw) * qty;
      });

      const totalIgv = totalNet * igvFactor;
      const totalGross = totalNet + totalIgv;
      const insRate = Math.max(0, parseFloat(document.getElementById('assetInsuranceRateInput').value) || 0);
      const emission = Math.max(0, parseFloat(document.getElementById('insuranceEmissionPctInput').value) || 0);
      const insuredSum = totalGross;     // el seguro se calcula siempre sobre el valor de precio (con IGV)
      const annualPremium = insuredSum * (insRate / 1000) * (1 + emission / 100);
      const monthlyInsuranceNet = annualPremium / 12;

      const gpsMode = document.getElementById('gpsBillingTypeSelect').value;
      const gpsUnit = Math.max(0, parseFloat(document.getElementById('gpsUnitCostInput').value) || 0);
      const monthlyGpsNet = gpsMode === 'monthly' ? gpsUnit * totalUnits : 0;
      const upfrontGpsNet = gpsMode === 'upfront' ? gpsUnit * totalUnits : 0;

      state.assetTotals = { totalUnits, totalNet, totalIgv, totalGross, monthlyInsuranceNet, monthlyGpsNet, upfrontGpsNet };

      document.getElementById('assetsTotalUnits').textContent = `${totalUnits} unid.`;
      document.getElementById('assetsTotalNet').textContent = formatMoney(totalNet);
      document.getElementById('assetsTotalIgv').textContent = formatMoney(totalIgv);
      document.getElementById('assetsTotalGross').textContent = formatMoney(totalGross);
      document.getElementById('insuranceAnnualBadge').textContent = `Prima Anual: ${formatMoney(annualPremium)}`;
      document.getElementById('monthlyInsurancePreview').textContent = `${formatMoney(monthlyInsuranceNet)} / mes`;
      document.getElementById('gpsUnitsBadge').textContent = `${totalUnits} unid.`;
      document.getElementById('monthlyGpsPreview').textContent = gpsMode === 'upfront' ? `${formatMoney(upfrontGpsNet)} (Único)` : `${formatMoney(monthlyGpsNet)} / mes`;
      document.getElementById('footerNetAssets').textContent = formatMoney(totalNet);
      document.getElementById('footerInsurance').textContent = formatMoney(monthlyInsuranceNet);
      document.getElementById('footerGps').textContent = gpsMode === 'upfront' ? `${formatMoney(upfrontGpsNet)} único` : `${formatMoney(monthlyGpsNet)}/mes`;
      syncFromTab1Values();
    }

    function syncFromTab1Values() {
      document.getElementById('amountInput').value = state.assetTotals.totalNet.toFixed(2);
      document.getElementById('simAssetInsuranceInput').value = state.assetTotals.monthlyInsuranceNet.toFixed(2);
      document.getElementById('simGpsMonthlyInput').value = state.assetTotals.monthlyGpsNet.toFixed(2);
    }

    function setOperationType(type) {
      type = 'leasing';            // copia: solo Leasing Financiero
      state.operationType = type;
      const isLeasing = type === 'leasing';
      document.getElementById('btnOpLeasing').className = isLeasing ? 'py-2 px-3 text-xs font-bold rounded-xl border-2 border-tsf-magenta bg-tsf-magentaLight text-tsf-magenta' : 'py-2 px-3 text-xs font-semibold rounded-xl border border-slate-200 bg-white text-slate-600';
      
      document.getElementById('residualBox').classList.toggle('opacity-40', !isLeasing);
      document.getElementById('residualBox').classList.toggle('pointer-events-none', !isLeasing);

      const igvPct = appConfig.tax.igvRatePct;
      document.getElementById('igvRuleHelper').textContent = isLeasing
        ? `IGV Leasing (${igvPct}%): aplica sobre la cuota total. El seguro y el GPS se financian y devengan interés a la misma TEA del bien.`
        : `IGV Crédito Directo (${igvPct}%): Capital exonerado. Intereses ${appConfig.tax.creditInterestHasIgv ? 'afectos' : 'exonerados (SBS)'}.`;
      recalculate();
    }

    function autoAdjustFirstDueDate() {
      const s = document.getElementById('startDateInput').value; if (!s) return;
      const [y, m, d] = s.split('-').map(Number);
      const dt = new Date(y, m - 1, d + 30);
      document.getElementById('firstDueDateInput').value = `${dt.getFullYear()}-${String(dt.getMonth()+1).padStart(2,'0')}-${String(dt.getDate()).padStart(2,'0')}`;
    }

    function renderPrepaymentsList() {
      const c = document.getElementById('prepaymentsContainer');
      c.innerHTML = '';
      document.getElementById('emptyPrepaymentsHint').classList.toggle('hidden', state.prepayments.length > 0);
      state.prepayments.forEach(p => {
        const div = document.createElement('div');
        div.className = 'p-2.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2';
        div.innerHTML = `
          <div class="grid grid-cols-12 gap-2 items-center">
            <div class="col-span-4"><input type="number" min="1" value="${p.period}" data-on-change="updatePrepayment(${p.id},'period',this.value)" class="w-full px-2 py-1 text-xs font-bold bg-white border rounded-lg" title="Cuota N°" /></div>
            <div class="col-span-6"><input type="number" min="1" step="500" value="${p.amount}" data-on-change="updatePrepayment(${p.id},'amount',this.value)" class="w-full px-2 py-1 text-xs font-bold text-emerald-800 bg-white border rounded-lg" /></div>
            <div class="col-span-2 text-right"><button type="button" data-on-click="removePrepayment(${p.id})" class="text-slate-400 hover:text-asc-red font-bold">✕</button></div>
          </div>
          <select data-on-change="updatePrepayment(${p.id},'mode',this.value)" class="w-full px-2 py-1 text-xs font-semibold bg-white border rounded-lg">
            <option value="reduce_term" ${p.mode==='reduce_term'?'selected':''}>Reducción de Plazo</option>
            <option value="reduce_installment" ${p.mode==='reduce_installment'?'selected':''}>Reducción de Cuota</option>
          </select>`;
        c.appendChild(div);
      });
    }
    function addPrepaymentRow() { state.prepayments.push({ id: state.nextPrepaymentId++, period: 12, amount: 15000, mode: 'reduce_term' }); renderPrepaymentsList(); recalculate(); }
    function updatePrepayment(id, f, v) { const p = state.prepayments.find(x => x.id === id); if (p) { p[f] = f==='mode' ? v : Math.max(1, parseFloat(v)||0); recalculate(); } }
    function removePrepayment(id) { state.prepayments = state.prepayments.filter(x => x.id !== id); renderPrepaymentsList(); recalculate(); }

    function parseLocalDate(str) { const [y, m, d] = (str || '2026-01-01').split('-').map(Number); return new Date(y, m - 1, d); }
    function formatDateES(d) { return `${String(d.getDate()).padStart(2,'0')}/${String(d.getMonth()+1).padStart(2,'0')}/${d.getFullYear()}`; }
    function diffDays(d1, d2) { return Math.max(1, Math.round((d2 - d1) / 86400000)); }

    function calculateFrenchPayment(bal, res, r, n) {
      if (n <= 0) return bal;
      if (r === 0) return (bal - res) / n;
      return (bal - res / Math.pow(1 + r, n)) * ((r * Math.pow(1 + r, n)) / (Math.pow(1 + r, n) - 1));
    }

    function computePeriodIgv(opType, cap, interest, segGps, fee) {
      const igvRate = appConfig.tax.igvRatePct / 100;
      if (opType === 'leasing') return (cap + interest + segGps + fee) * igvRate;
      const taxableInt = appConfig.tax.creditInterestHasIgv ? interest : 0;
      const taxableSeg = appConfig.tax.creditInsuranceHasIgv ? segGps : 0;
      return (taxableInt + taxableSeg + fee) * igvRate;
    }

    function buildSchedule(params, applyPrepayments = true) {
      const { operationType, principal, residualValue, teaPct, dayBase, periodicityMonths, totalInstallments, graceTotal, gracePartial, graceOrder, assetInsuranceMonthly, gpsMonthly, gpsBillingType, gpsCoverage, monthlyFee, startDateStr, firstDueDateStr, prepayments } = params;
      const tea = teaPct / 100;
      const ted = tea > 0 ? Math.pow(1 + tea, 1 / dayBase) - 1 : 0;
      const stdDays = 30 * periodicityMonths;
      const tepStd = tea > 0 ? Math.pow(1 + ted, stdDays) - 1 : 0;

      const startDate = parseLocalDate(startDateStr);
      const firstDueDate = firstDueDateStr ? parseLocalDate(firstDueDateStr) : new Date(startDate.getFullYear(), startDate.getMonth() + periodicityMonths, startDate.getDate());

      const graceSeq = [];
      if (graceOrder === 'total_first') {
        for (let i=0;i<graceTotal;i++) graceSeq.push('gt');
        for (let i=0;i<gracePartial;i++) graceSeq.push('gp');
      } else {
        for (let i=0;i<gracePartial;i++) graceSeq.push('gp');
        for (let i=0;i<graceTotal;i++) graceSeq.push('gt');
      }

      const prepMap = {};
      if (applyPrepayments) {
        prepayments.forEach(p => {
          if (p.amount > 0 && p.period >= 1) {
            if (!prepMap[p.period]) prepMap[p.period] = { amount: 0, mode: p.mode };
            prepMap[p.period].amount += p.amount;
            if (p.mode === 'reduce_term') prepMap[p.period].mode = 'reduce_term';
          }
        });
      }

      const schedule = [];
      let balance = principal, baseInst = null, firstRegTot = 0, firstRegNoIgv = 0, period = 1, prevDate = startDate;

      while (balance > 0.005 && period <= 400) {
        const startBal = balance;
        const dueDate = period === 1 ? firstDueDate : new Date(firstDueDate.getFullYear(), firstDueDate.getMonth() + (period - 1) * periodicityMonths, firstDueDate.getDate());
        const days = period === 1 ? diffDays(startDate, firstDueDate) : (dayBase === 360 ? stdDays : diffDays(prevDate, dueDate));
        prevDate = dueDate;

        const rate = period === 1 ? (Math.pow(1 + ted, days) - 1) : tepStd;
        const interest = startBal * rate;
        const insP = assetInsuranceMonthly * periodicityMonths;
        const gpsActive = gpsBillingType === 'monthly' && (gpsCoverage === 'all_term' || (period * periodicityMonths) <= parseInt(gpsCoverage, 10));
        const segGps = insP + (gpsActive ? gpsMonthly * periodicityMonths : 0);
        const feeP = monthlyFee * periodicityMonths;

        let type = 'Ordinaria', badge = 'bg-slate-100 text-slate-700', amort = 0, prep = 0;

        if (period <= graceSeq.length) {
          if (graceSeq[period - 1] === 'gt') {
            type = 'Gracia Total'; badge = 'bg-amber-100 text-amber-800';
            balance = startBal + interest;
            if (prepMap[period]) { prep = Math.min(prepMap[period].amount, balance); balance -= prep; type = 'G. Total+Prep.'; badge = 'bg-emerald-100 text-emerald-900'; }
            const igv = computePeriodIgv(operationType, prep, 0, segGps, feeP);
            schedule.push({ period, dueDate: formatDateES(dueDate), days, periodType: type, badgeClass: badge, startBalance: startBal, amortization: 0, interest, prepayment: prep, segGps, feePeriod: feeP, igv, totalInstallment: segGps + feeP + igv + prep, endBalance: Math.max(0, balance) });
          } else {
            type = 'Gracia Parcial'; badge = 'bg-amber-100 text-tsf-magenta';
            if (prepMap[period]) { prep = Math.min(prepMap[period].amount, balance); balance -= prep; type = 'G. Parcial+Prep.'; badge = 'bg-emerald-100 text-emerald-900'; }
            const igv = computePeriodIgv(operationType, prep, interest, segGps, feeP);
            schedule.push({ period, dueDate: formatDateES(dueDate), days, periodType: type, badgeClass: badge, startBalance: startBal, amortization: 0, interest, prepayment: prep, segGps, feePeriod: feeP, igv, totalInstallment: interest + segGps + feeP + igv + prep, endBalance: Math.max(0, balance) });
          }
        } else {
          if (baseInst === null) baseInst = calculateFrenchPayment(startBal, residualValue, tepStd, Math.max(1, totalInstallments - (period - 1)));
          let schedAmort = Math.max(0, baseInst - interest);
          const isLast = (period >= totalInstallments && (!prepMap[period] || prepMap[period].mode === 'reduce_installment'));
          if (isLast || (startBal - schedAmort) <= residualValue + 0.01) {
            amort = startBal; type = residualValue > 0 ? 'Cuota + Op. Compra' : 'Liquidación'; badge = 'bg-slate-200 text-asc-navy';
          } else { amort = Math.min(schedAmort, startBal); }
          balance = startBal - amort;

          if (prepMap[period] && balance > 0.005) {
            prep = Math.min(prepMap[period].amount, balance);
            balance -= prep;
            type = prepMap[period].mode === 'reduce_term' ? 'Prepago (↓Plazo)' : 'Prepago (↓Cuota)';
            badge = 'bg-emerald-100 text-emerald-900';
            if (balance > 0.005 && prepMap[period].mode === 'reduce_installment') {
              baseInst = calculateFrenchPayment(balance, residualValue, tepStd, Math.max(1, totalInstallments - period));
            }
          }
          const igv = computePeriodIgv(operationType, amort + prep, interest, segGps, feeP);
          const subNoIgv = amort + interest + segGps + feeP;
          const totalInst = subNoIgv + igv + prep;
          if (firstRegTot === 0) { firstRegNoIgv = subNoIgv; firstRegTot = subNoIgv + computePeriodIgv(operationType, amort, interest, segGps, feeP); }
          schedule.push({ period, dueDate: formatDateES(dueDate), days, periodType: type, badgeClass: badge, startBalance: startBal, amortization: amort, interest, prepayment: prep, segGps, feePeriod: feeP, igv, totalInstallment: totalInst, endBalance: Math.max(0, balance) });
        }
        if (balance <= 0.005) break;
        period++;
      }

      const totals = schedule.reduce((a, r) => {
        a.amortization += r.amortization; a.interest += r.interest; a.prepayment += r.prepayment;
        a.segGps += r.segGps; a.feePeriod += r.feePeriod; a.igv += r.igv; a.totalInstallment += r.totalInstallment;
        return a;
      }, { amortization: 0, interest: 0, prepayment: 0, segGps: 0, feePeriod: 0, igv: 0, totalInstallment: 0 });

      return { schedule, totals, firstRegTot, firstRegNoIgv, tepStd, ted };
    }

    function calculateTCEA(netPrincipal, schedule, periodicityMonths) {
      if (!schedule.length || netPrincipal <= 0) return 0;
      const cf = [-netPrincipal, ...schedule.map(r => r.totalInstallment)];
      let irr = 0.012 * periodicityMonths;
      for (let i = 0; i < 60; i++) {
        let npv = 0, dNpv = 0;
        for (let t = 0; t < cf.length; t++) {
          npv += cf[t] / Math.pow(1 + irr, t);
          if (t > 0) dNpv -= (t * cf[t]) / Math.pow(1 + irr, t + 1);
        }
        if (Math.abs(npv) < 1e-6 || Math.abs(dNpv) < 1e-10) break;
        irr -= npv / dNpv;
      }
      const tcea = (Math.pow(1 + irr, 12 / periodicityMonths) - 1) * 100;
      return isFinite(tcea) && tcea >= 0 ? tcea : 0;
    }

    function validatePolicies(tea, downPct, term, graceSum, resPct) {
      const p = appConfig.policies;
      const errors = [];
      const teaMin = state.currency === 'USD' ? p.teaMinUSD : p.teaMinPEN;
      const teaMax = state.currency === 'USD' ? p.teaMaxUSD : p.teaMaxPEN;

      const mark = (id, bad) => document.getElementById(id).classList.toggle('input-error', bad);
      mark('teaInput', tea < teaMin || tea > teaMax);
      if (tea < teaMin || tea > teaMax) errors.push(`TEA (${tea}%) fuera del rango permitido (${teaMin}% - ${teaMax}%).`);

      mark('downPaymentPct', downPct < p.minDownPaymentPct);
      if (downPct < p.minDownPaymentPct) errors.push(`Cuota inicial (${downPct}%) menor al mínimo (${p.minDownPaymentPct}%).`);

      mark('termInput', term < p.minTermMonths || term > p.maxTermMonths);
      if (term < p.minTermMonths || term > p.maxTermMonths) errors.push(`Plazo (${term}m) fuera de política (${p.minTermMonths} - ${p.maxTermMonths}m).`);

      mark('graceTotalInput', graceSum > p.maxGraceInstallments);
      mark('gracePartialInput', graceSum > p.maxGraceInstallments);
      if (graceSum > p.maxGraceInstallments) errors.push(`Cuotas de gracia (${graceSum}) exceden el máximo permitido (${p.maxGraceInstallments}).`);

      mark('residualPct', state.operationType === 'leasing' && resPct > p.maxResidualPct);
      if (state.operationType === 'leasing' && resPct > p.maxResidualPct) errors.push(`Opción de compra (${resPct}%) excede el máximo (${p.maxResidualPct}%).`);

      state.hasPolicyViolation = errors.length > 0;
      const box = document.getElementById('alertBox');
      if (errors.length > 0) {
        document.getElementById('alertMessage').innerHTML = errors.map(e => `• ${escapeHtml(e)}`).join('<br>');
        box.classList.remove('hidden');
      } else {
        box.classList.add('hidden');
      }
    }

    // Reparte amortización e interés de cada cuota entre bien, seguro y GPS.
    // Equivale a tres préstamos con la misma TEA y plazo (la opción de compra pertenece al bien):
    // peso de cada componente = saldo − valor presente de la opción de compra (solo bien).
    function descomponerCuotas(schedule, ctx) {
      let bB = ctx.bien, bS = ctx.seg, bG = ctx.gps;
      const tot = { aB: 0, aS: 0, aG: 0, iB: 0, iS: 0, iG: 0 };
      schedule.forEach(r => {
        const w = r.startBalance > 0 ? r.interest / r.startBalance : 0;
        const iB = bB * w, iS = bS * w, iG = bG * w;
        let aB = 0, aS = 0, aG = 0;
        if (/^(Gracia Total|G\. Total)/.test(r.periodType)) {
          bB += iB; bS += iS; bG += iG;                          // el interés se capitaliza
        } else if (r.amortization > 0) {
          if (/Op\. Compra|Liquidaci/.test(r.periodType)) { aB = bB; aS = bS; aG = bG; }
          else {
            const m = Math.max(1, ctx.totalInst - (r.period - 1));
            const wB = Math.max(0, bB - ctx.res * Math.pow(1 + ctx.tep, -m));
            const sum = (wB + bS + bG) || 1, pago = r.amortization + r.interest;
            aS = Math.min(bS, Math.max(0, pago * bS / sum - iS));
            aG = Math.min(bG, Math.max(0, pago * bG / sum - iG));
            aB = Math.max(0, r.amortization - aS - aG);
          }
          bB -= aB; bS -= aS; bG -= aG;
        }
        if (r.prepayment > 0) {                                  // el prepago reduce el capital del bien
          let p = r.prepayment;
          const pb = Math.min(bB, p); bB -= pb; p -= pb;
          const ps = Math.min(bS, p); bS -= ps; p -= ps;
          bG = Math.max(0, bG - p);
        }
        Object.assign(r, { aB, aS, aG, iB, iS, iG });
        tot.aB += aB; tot.aS += aS; tot.aG += aG; tot.iB += iB; tot.iS += iS; tot.iG += iG;
      });
      return tot;
    }

    function recalculate() {
      const rawNet = Math.max(0, parseFloat(document.getElementById('amountInput').value) || 0);
      const downPct = Math.max(0, parseFloat(document.getElementById('downPaymentPct').value) || 0);
      const resPct = state.operationType === 'leasing' ? Math.max(0, parseFloat(document.getElementById('residualPct').value) || 0) : 0;
      const downAmt = rawNet * (downPct / 100);
      const resVal = rawNet * (resPct / 100);
      const principal = Math.max(0, rawNet - downAmt);

      document.getElementById('downPaymentAmtText').textContent = formatMoney(downAmt);
      document.getElementById('residualAmtText').textContent = formatMoney(resVal);
      document.getElementById('netFinancedText').textContent = formatMoney(principal);

      const tea = Math.max(0, parseFloat(document.getElementById('teaInput').value) || 0);
      const term = Math.max(1, parseInt(document.getElementById('termInput').value, 10) || 36);
      const periodicity = parseInt(document.getElementById('periodicitySelect').value, 10) || 1;
      const cuotasBase = Math.max(1, Math.round(term / periodicity));
      const gTotal = Math.max(0, parseInt(document.getElementById('graceTotalInput').value, 10) || 0);
      const gPartial = Math.max(0, parseInt(document.getElementById('gracePartialInput').value, 10) || 0);

      validatePolicies(tea, downPct, term, gTotal + gPartial, resPct);
      const totalInst = cuotasBase + gTotal + gPartial;     // la gracia se SUMA al plazo elegido (36 + 2 = 38 cuotas)

      const structPct = Math.max(0, parseFloat(document.getElementById('structuringFeePctInput').value) || 0);
      const structFee = principal * (structPct / 100);
      const igvMult = 1 + (appConfig.tax.igvRatePct / 100);
      document.getElementById('structuringFeeAmtHint').textContent = `Inicial: ${formatMoney(structFee)} (+IGV)`;
      document.getElementById('yearsDisplay').textContent = `${(term / 12).toFixed(1)} años (${totalInst} cuotas)`;

      const params = {
        operationType: state.operationType, principal, residualValue: resVal, teaPct: tea,
        dayBase: parseInt(document.getElementById('dayBaseSelect').value, 10) || 360,
        periodicityMonths: periodicity, totalInstallments: totalInst,
        graceTotal: gTotal, gracePartial: gPartial, graceOrder: document.getElementById('graceOrderSelect').value,
        assetInsuranceMonthly: parseFloat(document.getElementById('simAssetInsuranceInput').value) || 0,
        gpsMonthly: parseFloat(document.getElementById('simGpsMonthlyInput').value) || 0,
        gpsBillingType: document.getElementById('gpsBillingTypeSelect').value,
        gpsCoverage: document.getElementById('gpsCoverageSelect').value,
        monthlyFee: parseFloat(document.getElementById('monthlyFeeInput').value) || 0,
        startDateStr: document.getElementById('startDateInput').value,
        firstDueDateStr: document.getElementById('firstDueDateInput').value,
        prepayments: state.prepayments
      };

      // --- Leasing: seguro y GPS se financian (capital) y devengan interés a la misma TEA ---
      // Meses de cobertura = plazo elegido + 1 + meses de gracia (p. ej. 36 + 1 + 2 = 39)
      const mesesTotal = term + 1 + (gTotal + gPartial) * periodicity;
      // usa el valor sin redondear de la pestaña 1 salvo que el asesor haya editado el campo manualmente
      const sinRedond = (campo, exacto) => Math.abs(campo - exacto) < 0.006 ? exacto : campo;
      const insMensual = sinRedond(params.assetInsuranceMonthly, state.assetTotals.monthlyInsuranceNet);
      const gpsMensual = sinRedond(params.gpsMonthly, state.assetTotals.monthlyGpsNet);
      const segCap = insMensual * mesesTotal;
      const gpsMeses = params.gpsCoverage === 'all_term' ? mesesTotal : Math.min(mesesTotal, parseInt(params.gpsCoverage, 10) || 0);
      const gpsCap = params.gpsBillingType === 'monthly' ? gpsMensual * gpsMeses : 0;
      const principalTot = principal + segCap + gpsCap;
      params.principal = principalTot; params.assetInsuranceMonthly = 0; params.gpsMonthly = 0;

      const base = buildSchedule(params, false);
      const active = buildSchedule(params, true);
      Object.assign(active.totals, descomponerCuotas(active.schedule, { bien: principal, seg: segCap, gps: gpsCap, res: resVal, tep: active.tepStd, totalInst }));
      state.baseSchedule = base.schedule;
      state.lastSchedule = active.schedule;
      state.lastTotals = active.totals;

      document.getElementById('temDisplay').textContent = `TEP: ${(active.tepStd*100).toFixed(4)}%`;
      const upfrontDeductions = (structFee + state.assetTotals.upfrontGpsNet) * igvMult;
      const tcea = calculateTCEA(Math.max(1, principalTot - upfrontDeductions), active.schedule, periodicity);

      document.getElementById('kpiRegularInstallment').textContent = formatMoney(active.firstRegTot);
      document.getElementById('kpiRegularNoIgv').textContent = `Sin IGV: ${formatMoney(active.firstRegNoIgv)}`;
      document.getElementById('kpiTotalInterest').textContent = formatMoney(active.totals.interest);
      const savedInt = Math.max(0, base.totals.interest - active.totals.interest);
      document.getElementById('kpiInterestSavings').textContent = savedInt > 0.5 ? `Ahorro: ${formatMoney(savedInt)}` : 'Sin prepagos';
      document.getElementById('kpiChargesAndIgv').textContent = formatMoney(active.totals.segGps + active.totals.feePeriod + active.totals.igv);
      document.getElementById('kpiIgvBreakdown').textContent = `IGV Total: ${formatMoney(active.totals.igv)}`;
      document.getElementById('kpiTotalPaid').textContent = formatMoney(active.totals.totalInstallment);
      document.getElementById('kpiEffectiveTermTcea').textContent = `${active.schedule.length} cuotas • TCEA: ${tcea.toFixed(2)}%`;

      state.lastSummary = { principal, principalTot, segCap, gpsCap, downAmt, resVal, regularInstallment: active.firstRegTot, tcea };
      document.getElementById('scheduleSubtitle').textContent = `Leasing Financiero • Capital total: ${formatMoney(principalTot)} (bien ${formatMoney(principal)} + seguro ${formatMoney(segCap)} + GPS ${formatMoney(gpsCap)}; ${mesesTotal} meses de cobertura)`;

      renderScheduleTable(active.schedule, active.totals);
      renderSvgChart(active.schedule);
    }

    function renderScheduleTable(schedule, totals) {
      const f = v => formatMoney(v, false);
      document.getElementById('scheduleTableBody').innerHTML = schedule.map(r => `
        <tr class="${r.prepayment > 0 ? 'bg-emerald-50/40' : 'hover:bg-slate-50'}">
          <td class="py-2 px-2 text-center font-bold">${r.period}</td>
          <td class="py-2 px-2 text-[11px] text-slate-500">${escapeHtml(r.dueDate)}</td>
          <td class="py-2 px-2 text-center text-[11px] text-slate-400">${r.days}</td>
          <td class="py-2 px-2"><span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${r.badgeClass}">${escapeHtml(r.periodType)}</span></td>
          <td class="py-2 px-2 text-right tabular-nums">${f(r.startBalance)}</td>
          <td class="py-2 px-2 text-right tabular-nums font-semibold text-asc-navy">${f(r.aB)}</td>
          <td class="py-2 px-2 text-right tabular-nums text-asc-navy">${f(r.aS + r.aG)}</td>
          <td class="py-2 px-2 text-right tabular-nums text-amber-700">${f(r.iB)}</td>
          <td class="py-2 px-2 text-right tabular-nums text-amber-700">${f(r.iS + r.iG)}</td>
          <td class="py-2 px-2 text-right tabular-nums font-bold ${r.prepayment>0?'text-emerald-700':'text-slate-300'}">${f(r.prepayment)}</td>
          <td class="py-2 px-2 text-right tabular-nums">${f(r.feePeriod)}</td>
          <td class="py-2 px-2 text-right tabular-nums text-slate-500">${f(r.igv)}</td>
          <td class="py-2 px-2 text-right tabular-nums font-extrabold text-asc-navy bg-tsf-goldLight/40">${f(r.totalInstallment)}</td>
          <td class="py-2 px-2 text-right tabular-nums font-semibold">${f(r.endBalance)}</td>
        </tr>`).join('');

      document.getElementById('scheduleTableFoot').innerHTML = `
        <tr>
          <td colspan="5" class="py-2.5 px-2 text-right text-[10px] uppercase">Totales (${CURRENCY_SYMBOLS[state.currency]}):</td>
          <td class="py-2.5 px-2 text-right tabular-nums text-asc-navy">${f(totals.aB)}</td>
          <td class="py-2.5 px-2 text-right tabular-nums text-asc-navy">${f(totals.aS + totals.aG)}</td>
          <td class="py-2.5 px-2 text-right tabular-nums text-amber-700">${f(totals.iB)}</td>
          <td class="py-2.5 px-2 text-right tabular-nums text-amber-700">${f(totals.iS + totals.iG)}</td>
          <td class="py-2.5 px-2 text-right tabular-nums text-emerald-800">${f(totals.prepayment)}</td>
          <td class="py-2.5 px-2 text-right tabular-nums">${f(totals.feePeriod)}</td>
          <td class="py-2.5 px-2 text-right tabular-nums">${f(totals.igv)}</td>
          <td class="py-2.5 px-2 text-right tabular-nums text-asc-navy bg-tsf-goldLight/70">${f(totals.totalInstallment)}</td>
          <td></td>
        </tr>`;
    }

    function renderSvgChart(schedule) {
      const c = document.getElementById('svgChartContainer');
      if (!schedule.length) { c.innerHTML = ''; return; }
      const W = 900, H = 240, p = { t: 15, r: 50, b: 20, l: 50 }, pw = W - p.l - p.r, ph = H - p.t - p.b;
      const maxI = Math.max(...schedule.map(r => r.totalInstallment), 1) * 1.1;
      const maxB = Math.max(...schedule.map(r => r.startBalance), 1) * 1.05;
      const step = pw / schedule.length, bw = Math.max(3, Math.min(20, step * 0.65));

      let svg = `<svg viewBox="0 0 ${W} ${H}" class="w-full h-full">`, pts = [];
      schedule.forEach((r, i) => {
        const cx = p.l + i * step + step / 2, x = cx - bw / 2;
        const hC = ((r.amortization + r.prepayment) / maxI) * ph, hI = (r.interest / maxI) * ph, hO = ((r.segGps + r.feePeriod + r.igv) / maxI) * ph;
        svg += `<rect x="${x}" y="${p.t+ph-hC}" width="${bw}" height="${hC}" fill="#000000"/>`;
        svg += `<rect x="${x}" y="${p.t+ph-hC-hI}" width="${bw}" height="${hI}" fill="#FFAB00"/>`;
        svg += `<rect x="${x}" y="${p.t+ph-hC-hI-hO}" width="${bw}" height="${hO}" fill="#FFAB00"/>`;
        pts.push(`${cx},${p.t + ph - (r.endBalance / maxB) * ph}`);
      });
      if (pts.length > 1) svg += `<polyline fill="none" stroke="#FF4400" stroke-width="2.2" points="${pts.join(' ')}"/>`;
      c.innerHTML = svg + `</svg>`;
    }

    function printProposal() {
      if (state.hasPolicyViolation) {
        showToast('Existen parámetros fuera de política TSF. Revisa las alertas en la Pestaña 2.', 'warning');
        switchTab(2);
        return;
      }
      window.print();
    }

    function renderProposalDocument() {
      const code = document.getElementById('quoteCodeInput').value.trim();
      const date = document.getElementById('quoteDateInput').value;
      document.getElementById('propHeaderCode').textContent = `Cotización N° ${code}`;
      document.getElementById('propHeaderMeta').textContent = `Emisión: ${date} • Moneda: ${state.currency} • Validez: ${appConfig.validityDays} días`;
      document.getElementById('propClientName').textContent = document.getElementById('clientNameInput').value;
      document.getElementById('propClientRucSector').textContent = `RUC: ${document.getElementById('clientRucInput').value} • ${document.getElementById('clientSectorSelect').value}`;
      document.getElementById('propClientContact').textContent = `${document.getElementById('clientContactInput').value} • ${document.getElementById('clientPhoneInput').value}`;
      document.getElementById('propStoreBranch').textContent = document.getElementById('storeBranchSelect').value;
      document.getElementById('propSellerInfo').textContent = `Asesor: ${document.getElementById('executiveInput').value} (${document.getElementById('sellerCodeInput').value})`;
      document.getElementById('propLegalNotes').textContent = appConfig.legalNotes;

      const priceMode = document.getElementById('assetPriceModeSelect').value;
      const igvFactor = appConfig.tax.igvRatePct / 100;
      document.getElementById('propAssetsBody').innerHTML = state.assets.map(a => {
        const qty = Math.max(1, parseInt(a.qty, 10) || 1);
        const raw = Math.max(0, parseFloat(a.unitPrice) || 0);
        const net = (priceMode === 'with_igv' ? raw / (1 + igvFactor) : raw) * qty;
        return `<tr>
          <td class="py-1.5 px-2.5 font-bold text-asc-navy">${escapeHtml(a.model)}</td>
          <td class="py-1.5 px-2.5">${escapeHtml(a.bodyType)}</td>
          <td class="py-1.5 px-2.5 text-slate-500">${escapeHtml(a.spec)}</td>
          <td class="py-1.5 px-2.5 text-center font-bold">${qty}</td>
          <td class="py-1.5 px-2.5 text-right tabular-nums">${formatMoney(net)}</td>
          <td class="py-1.5 px-2.5 text-right tabular-nums font-bold">${formatMoney(net * (1 + igvFactor))}</td>
        </tr>`;
      }).join('');

      const cards = [
        { l: 'Producto Financiero', v: state.operationType === 'leasing' ? 'Leasing Financiero' : 'Crédito Directo' },
        { l: 'Capital Financiado', v: formatMoney(state.lastSummary.principal || 0) },
        { l: 'TEA / TCEA Ref.', v: `${document.getElementById('teaInput').value}% / ${(state.lastSummary.tcea||0).toFixed(2)}%` },
        { l: 'Cuota Ordinaria', v: formatMoney(state.lastSummary.regularInstallment || 0) }
      ];
      document.getElementById('propConditionsGrid').innerHTML = cards.map(c => `<div class="p-3 rounded-xl bg-slate-50 border border-slate-200"><span class="block text-[10px] font-bold uppercase text-slate-500">${escapeHtml(c.l)}</span><span class="font-extrabold text-asc-navy">${escapeHtml(c.v)}</span></div>`).join('');

      const g = v => formatMoney(v, false);
      document.getElementById('propScheduleBody').innerHTML = state.lastSchedule.map(r => `
        <tr>
          <td class="py-1.5 px-2 text-center font-bold">${r.period}</td>
          <td class="py-1.5 px-2">${escapeHtml(r.dueDate)}</td>
          <td class="py-1.5 px-2">${escapeHtml(r.periodType)}</td>
          <td class="py-1.5 px-2 text-right tabular-nums">${g(r.aB)}</td>
          <td class="py-1.5 px-2 text-right tabular-nums">${g(r.aS + r.aG)}</td>
          <td class="py-1.5 px-2 text-right tabular-nums">${g(r.iB)}</td>
          <td class="py-1.5 px-2 text-right tabular-nums">${g(r.iS + r.iG)}</td>
          <td class="py-1.5 px-2 text-right tabular-nums">${g(r.prepayment)}</td>
          <td class="py-1.5 px-2 text-right tabular-nums">${g(r.feePeriod)}</td>
          <td class="py-1.5 px-2 text-right tabular-nums">${g(r.igv)}</td>
          <td class="py-1.5 px-2 text-right tabular-nums font-bold text-asc-navy">${g(r.totalInstallment)}</td>
          <td class="py-1.5 px-2 text-right tabular-nums">${g(r.endBalance)}</td>
        </tr>`).join('');
    }

    function collectQuote() {
      const v = id => document.getElementById(id).value;
      return {
        code: cleanText(v('quoteCodeInput'), 60), date: cleanText(v('quoteDateInput'), 10),
        commercialStatus: cleanText(v('quoteCommercialStatus'), 40), branch: cleanText(v('storeBranchSelect'), 120),
        executive: cleanText(v('executiveInput'), 120), sellerCode: cleanText(v('sellerCodeInput'), 30),
        ruc: cleanText(v('clientRucInput'), 11).replace(/\D/g, ''), client: cleanText(v('clientNameInput'), 160),
        sector: cleanText(v('clientSectorSelect'), 120), contact: cleanText(v('clientContactInput'), 120),
        phone: cleanText(v('clientPhoneInput'), 20), email: cleanText(v('clientEmailInput'), 254),
        operationType: state.operationType, currency: state.currency,
        totalUnits: state.assetTotals.totalUnits,
        fleetSummary: cleanText(state.assets.map(a => `${a.qty}x ${a.model}`).join(' + '), 1000),
        assetNet: state.assetTotals.totalNet,
        downPct: num(v('downPaymentPct')), resPct: num(v('residualPct')),
        principal: state.lastSummary.principal || 0, installment: state.lastSummary.regularInstallment || 0,
        tea: num(v('teaInput')), tcea: state.lastSummary.tcea || 0, term: num(v('termInput')),
        assets: sanitizeAssets(state.assets), schedule: sanitizeSchedule(state.lastSchedule),
        remoteStatus: 'Pendiente de envío', remoteError: '', syncedAt: 0, minimal: false
      };
    }

    async function saveAndSyncQuote() {
      if (syncing) return showToast('Hay una sincronización en curso; espera un momento.', 'info');
      recalculate();
      const obj = collectQuote();
      const errs = validateQuoteForSave(obj);
      if (errs.length) return showToast(errs[0] + (errs.length > 1 ? ` (+${errs.length - 1} más)` : ''), 'warning');

      syncing = true;
      try {
        if (remoteConfig.autoSync && serverSync) applyPushResult(obj, await pushQuoteToRemote(obj));
      } finally { syncing = false; }

      const idx = state.savedQuotes.findIndex(q => q.code === obj.code);     // mismo N° = misma cotización (sin duplicados)
      if (idx >= 0) state.savedQuotes[idx] = obj; else state.savedQuotes.unshift(obj);
      persistQuotes();
      renderSavedQuotesList();
      updateRemoteUI();
      renderTotalDashboard();

      if (obj.remoteStatus === 'Sincronizado') showToast(`Cotización ${obj.code} confirmada en el servidor de TOTAL.`, 'success');
      else if (obj.remoteStatus === 'Rechazado') showToast(`Cotización ${obj.code} rechazada: ${obj.remoteError}`, 'warning');
      else showToast(`Cotización ${obj.code} guardada como pendiente de envío${obj.remoteError ? ' (' + obj.remoteError + ')' : ''}; se enviará al sincronizar.`, 'info');
    }

    function renderSavedQuotesList() {
      const tbody = document.getElementById('savedQuotesTableBody');
      const qStr = (document.getElementById('savedSearchInput')?.value || '').toLowerCase();
      const list = state.savedQuotes.filter(q => `${q.code} ${q.client} ${q.ruc} ${q.fleetSummary}`.toLowerCase().includes(qStr));

      if (!list.length) {
        tbody.innerHTML = '<tr><td colspan="8" class="py-8 text-center text-slate-500">No hay cotizaciones registradas aún. Haz clic en "Guardar Cotización".</td></tr>';
        return;
      }

      tbody.innerHTML = list.map(q => {
        const isSynced = q.remoteStatus === 'Sincronizado';
        const badgeCls = isSynced ? 'bg-emerald-100 text-emerald-900 border-emerald-200' : 'bg-amber-100 text-amber-900 border-amber-300';
        return `<tr class="hover:bg-slate-50">
          <td class="py-2.5 px-3 font-extrabold text-asc-navy">${escapeHtml(q.code)}</td>
          <td class="py-2.5 px-3 text-slate-500">${escapeHtml(q.date)}</td>
          <td class="py-2.5 px-3">
            <p class="font-bold text-slate-900">${escapeHtml(q.client)}</p>
            <p class="text-[11px] text-slate-500">RUC: ${escapeHtml(q.ruc)}</p>
          </td>
          <td class="py-2.5 px-3 font-medium text-slate-700 max-w-[200px] truncate" title="${escapeHtml(q.fleetSummary)}">${escapeHtml(q.fleetSummary)}</td>
          <td class="py-2.5 px-3">
            <p class="font-semibold text-slate-800">${escapeHtml(q.executive)}</p>
            <p class="text-[11px] text-slate-400 truncate max-w-[160px]">${escapeHtml(q.branch)}</p>
          </td>
          <td class="py-2.5 px-3 text-right tabular-nums font-bold text-asc-navy">${formatMoney(q.principal, true, q.currency)}</td>
          <td class="py-2.5 px-3 text-center">
            <span title="${escapeHtml(q.remoteError || '')}" class="px-2 py-0.5 rounded-full text-[10px] font-bold border ${badgeCls}">${escapeHtml(q.remoteStatus || 'Pendiente de envío')}</span>
          </td>
          <td class="py-2.5 px-3 text-center space-x-2">
            <button type="button" data-act="open" data-code="${escapeHtml(q.code)}" class="font-bold text-tsf-magenta hover:underline">Abrir</button>
            <button type="button" data-act="del" data-code="${escapeHtml(q.code)}" class="font-bold text-asc-red hover:underline">Eliminar</button>
          </td>
        </tr>`;
      }).join('');
    }

    function loadSavedQuote(code) {
      const q = state.savedQuotes.find(x => x.code === code);
      if (!q) return;
      if (q.minimal) return showToast('Esta cotización ya fue confirmada en el servidor de TOTAL; el detalle local se eliminó por privacidad. Consúltala en la lista.', 'info');
      document.getElementById('quoteCodeInput').value = q.code;
      document.getElementById('quoteDateInput').value = q.date;
      document.getElementById('quoteCommercialStatus').value = q.commercialStatus || 'Borrador';
      document.getElementById('storeBranchSelect').value = q.branch;
      document.getElementById('executiveInput').value = q.executive;
      document.getElementById('sellerCodeInput').value = q.sellerCode;
      document.getElementById('clientRucInput').value = q.ruc;
      document.getElementById('clientNameInput').value = q.client;
      document.getElementById('clientSectorSelect').value = q.sector || 'Transporte de Carga y Logística';
      document.getElementById('clientContactInput').value = q.contact || '';
      document.getElementById('clientPhoneInput').value = q.phone || '';
      document.getElementById('clientEmailInput').value = q.email || '';
      if (q.assets && q.assets.length) { state.assets = sanitizeAssets(q.assets); state.nextAssetId = Math.max(...state.assets.map(a => a.id)) + 1; }
      setCurrency(q.currency || 'USD');
      setOperationType(q.operationType || 'leasing');
      document.getElementById('downPaymentPct').value = q.downPct || Number(window.POLITICAS_PILOTO.defaults.down);
      document.getElementById('residualPct').value = q.resPct || Number(window.POLITICAS_PILOTO.defaults.residual);
      document.getElementById('teaInput').value = q.tea || Number(window.POLITICAS_PILOTO.defaults.tea);
      document.getElementById('termInput').value = q.term || Number(window.POLITICAS_PILOTO.defaults.term);
      syncHeaderMeta();
      recalculateAssetsAndSync();
      recalculate();
      switchTab(1);
      showToast(`Cotización ${code} cargada.`, 'info');
    }

    function deleteSavedQuote(code) {
      const q = state.savedQuotes.find(x => x.code === code);
      if (q && q.remoteStatus !== 'Sincronizado' && !confirm('Esta cotización aún no se envió al servidor de TOTAL. ¿Eliminarla de la lista?')) return;
      state.savedQuotes = state.savedQuotes.filter(x => x.code !== code);
      persistQuotes();
      renderSavedQuotesList();
      updateRemoteUI();
    }

    function createNewQuote() {
      document.getElementById('quoteCodeInput').value = newQuoteCode();   // único sin servidor (fecha + azar criptográfico)
      document.getElementById('clientRucInput').value = '';
      document.getElementById('clientNameInput').value = '';
      document.getElementById('clientContactInput').value = '';
      document.getElementById('clientPhoneInput').value = '';
      document.getElementById('clientEmailInput').value = '';
      syncHeaderMeta();
      switchTab(1);
    }

    function exportToCSV() {
      recalculate();
      const sep = ';', sym = CURRENCY_SYMBOLS[state.currency];
      const lines = [
        csvCell(`${appConfig.companyName} x ${appConfig.channelName} - Campaña Isuzu`),
        [csvCell('Cotización'), csvCell(document.getElementById('quoteCodeInput').value), csvCell('Cliente'), csvCell(document.getElementById('clientNameInput').value)].join(sep),
        ['N', 'Vencimiento', 'Dias', 'Tipo', `Saldo_Ini_${sym}`, `Amort_Bien_${sym}`, `Amort_Seguro_${sym}`, `Amort_GPS_${sym}`, `Int_Bien_${sym}`, `Int_Seguro_${sym}`, `Int_GPS_${sym}`, `Prepago_${sym}`, `Portes_${sym}`, `IGV_${sym}`, `Total_${sym}`, `Saldo_Fin_${sym}`].join(sep),
        ...state.lastSchedule.map(r => [r.period, r.dueDate, r.days, `"${r.periodType}"`, r.startBalance.toFixed(2), r.aB.toFixed(2), r.aS.toFixed(2), r.aG.toFixed(2), r.iB.toFixed(2), r.iS.toFixed(2), r.iG.toFixed(2), r.prepayment.toFixed(2), r.feePeriod.toFixed(2), r.igv.toFixed(2), r.totalInstallment.toFixed(2), r.endBalance.toFixed(2)].join(sep))
      ];
      const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `${cleanText(document.getElementById('quoteCodeInput').value, 60).replace(/[^A-Za-z0-9._-]/g, '_') || 'cotizacion'}.csv`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    }


    // ---------------- Pantallas de acceso y navegación ----------------
    window.PORTAL_ROLE = null;
    let selectedPortalRole = null;
    const PREFE_KEY = 'prefe_pendiente_v1';
    let prefeQueue = [];
    function readPrefeQueue() { try { const a = JSON.parse(localStorage.getItem(PREFE_KEY) || '[]'); return Array.isArray(a) ? a : []; } catch(e) { return []; } }
    function writePrefeQueue() { try { localStorage.setItem(PREFE_KEY, JSON.stringify(prefeQueue)); } catch(e) {} }

    // Acceso directo a la pantalla del entorno seleccionado .
    // No solicita credenciales ni las guarda; la autenticación real se conectará después.

    // Acceso con formulario reservado para la futura autenticación real.
    function selectPortalRole(role) {
      selectedPortalRole = role === 'total' ? 'total' : 'seller';
      const isTotal = selectedPortalRole === 'total';
      document.getElementById('loginChoiceView').classList.add('hidden');
      document.getElementById('loginFormView').classList.remove('hidden');
      document.getElementById('portalRoleMark').textContent = isTotal ? 'T' : 'SC';
      document.getElementById('portalRoleMark').classList.toggle('is-total', isTotal);
      document.getElementById('portalRoleEyebrow').textContent = isTotal ? 'ACCESO TOTAL' : 'ACCESO SANTA CLARA';
      document.getElementById('portalRoleSubtitle').textContent = isTotal
        ? 'Ingresa con la cuenta que te asignó TOTAL.'
        : 'Ingresa con la cuenta que te asignó Almacenes Santa Clara.';
      document.getElementById('portalLoginEmail').value = '';
      document.getElementById('portalLoginPassword').value = '';
      document.getElementById('portalLoginPassword').type = 'password';
      document.getElementById('portalPasswordToggle').textContent = 'Mostrar';
      setTimeout(() => document.getElementById('portalLoginEmail').focus(), 80);
    }
    function togglePortalPassword() {
      const input = document.getElementById('portalLoginPassword');
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      document.getElementById('portalPasswordToggle').textContent = show ? 'Ocultar' : 'Mostrar';
    }
    function submitPortalLogin(event) { /* no disponible en el portal externo */ }


    function portalGoToTop() {
      // Cambia de pantalla sin dejar al usuario en la posición de scroll anterior.
      const root = document.documentElement;
      const previous = root.style.scrollBehavior;
      root.style.scrollBehavior = 'auto';
      window.scrollTo(0, 0);
      requestAnimationFrame(() => { root.style.scrollBehavior = previous || 'smooth'; });
    }
    function enterPortal(role) {
      window.PORTAL_ROLE = 'seller';
      document.getElementById('loginScreen').classList.add('hidden');
      document.getElementById('appShell').classList.remove('hidden');
      document.getElementById('roleBadge').textContent = 'SANTA CLARA';
      switchTab(1); portalGoToTop();
    }
    function logoutPortal() {
      window.PORTAL_ROLE = null; selectedPortalRole = null;
      document.getElementById('appShell').classList.add('hidden');
      document.getElementById('loginScreen').classList.remove('hidden');
      selectPortalRole('seller'); portalGoToTop();
    }
    function renderTotalDashboard() { /* no disponible en el portal externo */ }
    function renderPrefeTable() { /* no disponible en el portal externo */ }

    window.addEventListener('DOMContentLoaded', async () => {
      const today = new Date().toISOString().slice(0, 10);
      document.getElementById('quoteDateInput').value = today;
      document.getElementById('startDateInput').value = today;
      autoAdjustFirstDueDate();
      appConfig = loadConfig();
      state.savedQuotes = loadQuotesFromStorage();
      prefeQueue = readPrefeQueue();
      document.getElementById('savedCountBadge').textContent = state.savedQuotes.length;
      renderPrepaymentsList();
      applyConfigToUI();
      setOperationType('leasing');
      document.getElementById('quoteCodeInput').value = newQuoteCode();
      syncHeaderMeta();
      updateRemoteUI();

      // Entradas: RUC/DNI solo dígitos; la lista usa delegación (sin onclick con datos del usuario)
      document.getElementById('clientRucInput').addEventListener('input', e => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 11); });
      document.getElementById('savedQuotesTableBody').addEventListener('click', e => {
        const b = e.target.closest('button[data-act]'); if (!b) return;
        if (b.dataset.act === 'open') loadSavedQuote(b.dataset.code); else if (b.dataset.act === 'del') deleteSavedQuote(b.dataset.code);
      });
      
      window.addEventListener('online', updateRemoteUI); window.addEventListener('offline', updateRemoteUI);

      { const sb = document.getElementById('insuranceBaseSelect'); sb.value = 'gross'; sb.disabled = true; sb.title = 'El seguro se calcula siempre sobre el valor de precio'; recalculateAssetsAndSync(); }
      document.getElementById('quoteCodeInput').addEventListener('input', () => { state.codeEdited = true; });
      await fetchServerConfig();
      renderTotalDashboard(); renderPrefeTable();
      if (!state.codeEdited) { document.getElementById('quoteCodeInput').value = newQuoteCode(); syncHeaderMeta(); }   // con el prefijo vigente
    });

// Valores predeterminados y flota: SIEMPRE los de la configuracion ficticia vigente (window.POLITICAS_PILOTO)
    function aplicarPredeterminados() {
      const P = window.POLITICAS_PILOTO, d = P.defaults, poner = (id, v) => { document.getElementById(id).value = v; };
      poner('teaInput', d.tea); poner('termInput', d.term); poner('downPaymentPct', d.down); poner('residualPct', d.residual);
      poner('graceTotalInput', d.grace_total); poner('gracePartialInput', d.grace_partial);
      poner('assetInsuranceRateInput', d.insurance_rate); poner('insuranceEmissionPctInput', d.insurance_emission); poner('gpsUnitCostInput', d.gps_unit);
      poner('structuringFeePctInput', d.structuring_fee); poner('monthlyFeeInput', d.monthly_fee);
      state.assets = P.fleet.map((f, i) => ({ id: i + 1, model: f[0], bodyType: f[1], spec: f[2], qty: f[3], unitPrice: f[4] }));
      state.nextAssetId = state.assets.length + 1;
    }
