/* Politicas y condiciones FICTICIAS del piloto: unica fuente de rangos, valores predeterminados y flota de esta pagina. */
window.POLITICAS_PILOTO = Object.freeze({
 "version": "PILOTO-FICTICIO-1",
 "quote_prefix": "PRUEBA-2026-",
 "policies": {
  "teaMinUSD": 8.0,
  "teaMaxUSD": 24.0,
  "teaMinPEN": 10.0,
  "teaMaxPEN": 28.0,
  "minDownPaymentPct": 10,
  "minTermMonths": 6,
  "maxTermMonths": 72,
  "maxGraceInstallments": 3,
  "maxResidualPct": 15,
  "defaultStructuringFeePct": 1.0,
  "defaultMonthlyFee": 5.0,
  "lockFeesForAdvisors": true
 },
 "tax": {
  "igvRatePct": 18.0,
  "creditInterestHasIgv": false,
  "creditInsuranceHasIgv": true
 },
 "defaults": {
  "tea": "15.00",
  "term": "24",
  "down": "20",
  "residual": "1",
  "grace_total": "0",
  "grace_partial": "1",
  "insurance_rate": "10.00",
  "insurance_emission": "2.00",
  "gps_unit": "20.00",
  "structuring_fee": "1.00",
  "monthly_fee": "5.00"
 },
 "fleet": [
  [
   "Isuzu NPR 5.0 Ton (Serie N)",
   "Furgón Cerrado Seco",
   "Unidad de prueba A",
   2,
   40000
  ],
  [
   "Isuzu FTR 12.0 Ton (Serie F)",
   "Baranda Rebatible / Plataforma",
   "Unidad de prueba B",
   1,
   60000
  ]
 ],
 "legal_notes": [
  "1. PILOTO DE PRUEBA: los datos, precios y condiciones de esta página son FICTICIOS y no tienen validez comercial.",
  "2. Propuesta referencial sin compromiso, sujeta a evaluación crediticia y aprobación. En Leasing Financiero todas las cuotas están afectas al IGV.",
  "3. Los importes definitivos los calcula y valida el servidor de TOTAL; ante cualquier diferencia prevalece ese cálculo."
 ]
});
