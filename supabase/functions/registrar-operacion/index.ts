// Edge Function: registrar-operacion (version 2, PROPUESTA)
// Proyecto: portal-santa-clara-total-poc
//
// NO DESPLEGAR SIN AUTORIZACION. Requiere, en este orden:
//   1. Ejecutar 03_hardening_operations.sql.
//   2. Crear el secreto RATE_LIMIT_PEPPER (32 caracteres o mas).
//   3. Mantener Verify JWT ACTIVADO.
//
// Es compatible con el formulario actual: si no llega request_id, el
// servidor genera uno, pero esa solicitud no queda protegida contra
// duplicados. Con REQUIRE_REQUEST_ID=true pasa a ser obligatorio.

import { createClient } from "npm:@supabase/supabase-js@2";

const ALLOWED_ORIGIN = "https://jchavez-pixel.github.io";
const COMPANY_CODE = "SANTA_CLARA";
const MAX_BODY_BYTES = 8 * 1024;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type RpcResult = {
  status: string;
  retry_after?: number;
  record_id?: string;
  created_at?: string;
  name_id?: string;
};

function responseHeaders(origin: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "Vary": "Origin",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "apikey, authorization, content-type, x-client-info",
    "Cache-Control": "no-store",
  };

  if (origin === ALLOWED_ORIGIN) {
    headers["Access-Control-Allow-Origin"] = ALLOWED_ORIGIN;
  }

  return headers;
}

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
  origin: string | null,
  extraHeaders: Record<string, string> = {},
) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...responseHeaders(origin), ...extraHeaders },
  });
}

function rateLimited(result: RpcResult, origin: string | null) {
  const seconds = result.retry_after ?? 60;
  return jsonResponse(
    { ok: false, message: "Demasiados intentos. Espere antes de volver a intentarlo.", retry_after: seconds },
    429,
    origin,
    { "Retry-After": String(seconds) },
  );
}

async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [digestA, digestB] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);

  const bytesA = new Uint8Array(digestA);
  const bytesB = new Uint8Array(digestB);
  let difference = 0;

  for (let i = 0; i < bytesA.length; i++) {
    difference |= bytesA[i] ^ bytesB[i];
  }

  return difference === 0;
}

function getServerKey(): string | null {
  // Primero la clave nueva; la heredada queda solo para la transicion.
  const secretKeysJson = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (secretKeysJson) {
    try {
      const secretKeys = JSON.parse(secretKeysJson);
      if (typeof secretKeys.default === "string") return secretKeys.default;
    } catch {
      // Continua con la clave heredada.
    }
  }
  return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? null;
}

// Solo se usa cf-connecting-ip, que fija la red de entrada.
// x-forwarded-for se descarta porque el cliente puede enviarlo.
// En IPv6 se usa el prefijo /64, que suele corresponder a una conexion.
function clientNetwork(request: Request): string {
  const ip = (request.headers.get("cf-connecting-ip") ?? "").trim().toLowerCase();

  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return ip;

  if (/^[0-9a-f:]+$/.test(ip) && ip.includes(":")) {
    const [head, tail] = ip.split("::");
    const left = head ? head.split(":") : [];
    const right = tail ? tail.split(":") : [];
    const middle = tail === undefined ? [] : Array(Math.max(0, 8 - left.length - right.length)).fill("0");
    return [...left, ...middle, ...right]
      .slice(0, 4)
      .map((part) => part.replace(/^0+(?=.)/, ""))
      .join(":") + "::/64";
  }

  console.warn("IP de origen no disponible: se usa un contador comun.");
  return "desconocida";
}

async function hmacHex(secret: string, value: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(value));
  return [...new Uint8Array(signature)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

async function handle(request: Request, origin: string | null): Promise<Response> {
  if (origin && origin !== ALLOWED_ORIGIN) {
    return jsonResponse({ ok: false, message: "Origen no autorizado." }, 403, origin);
  }

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: responseHeaders(origin) });
  }

  if (request.method !== "GET" && request.method !== "POST") {
    return jsonResponse({ ok: false, message: "Método no permitido." }, 405, origin);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serverKey = getServerKey();
  const sharedSecret = Deno.env.get("SANTA_CLARA_SHARED_KEY") || "";
  const pepper = Deno.env.get("RATE_LIMIT_PEPPER") || "";

  if (!supabaseUrl || !serverKey || !sharedSecret || pepper.length < 32) {
    console.error("Configuración incompleta de la función.");
    return jsonResponse({ ok: false, message: "El servicio no está configurado." }, 503, origin);
  }

  const db = createClient(supabaseUrl, serverKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

  const call = async (name: string, args: Record<string, unknown>): Promise<RpcResult | null> => {
    const { data, error } = await db.rpc(name, args);
    if (error || !data) {
      // Solo el codigo: nunca argumentos, claves ni detalles de PostgreSQL.
      console.error(`Error en ${name}:`, error?.code || "sin respuesta");
      return null;
    }
    return data as RpcResult;
  };

  const unavailable = () =>
    jsonResponse({ ok: false, message: "El servicio no está disponible. Intente nuevamente." }, 503, origin);

  const ipHash = await hmacHex(pepper, clientNetwork(request));

  if (request.method === "GET") {
    const state = await call("api_estado_servicio", { p_ip_hash: ipHash });
    if (!state) return unavailable();
    if (state.status === "rate_limited") return rateLimited(state, origin);
    return jsonResponse({ ok: true, service: "registrar-operacion", database: "connected" }, 200, origin);
  }

  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) {
    return jsonResponse({ ok: false, message: "La solicitud es demasiado grande." }, 413, origin);
  }

  let body: Record<string, unknown>;
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) {
      return jsonResponse({ ok: false, message: "La solicitud es demasiado grande." }, 413, origin);
    }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonResponse({ ok: false, message: "No se pudo interpretar el JSON." }, 400, origin);
  }

  const nameId = asString(body.name_id).toUpperCase();
  const clientName = asString(body.client_name);
  const clientRuc = asString(body.client_ruc).replace(/\D/g, "");
  const quoteCode = asString(body.quote_code);
  let requestId = asString(body.request_id).toLowerCase();

  if (!requestId && Deno.env.get("REQUIRE_REQUEST_ID") !== "true") {
    requestId = crypto.randomUUID();
  }

  if (!UUID_PATTERN.test(requestId)) {
    return jsonResponse({ ok: false, message: "El identificador de la solicitud no es válido." }, 400, origin);
  }

  if (!/^[A-Z0-9_-]{3,40}$/.test(nameId)) {
    return jsonResponse({ ok: false, message: "El identificador del trabajador no es válido." }, 400, origin);
  }

  if (!clientName || clientName.length > 160) {
    return jsonResponse({ ok: false, message: "Ingrese un cliente válido (máximo 160 caracteres)." }, 400, origin);
  }

  if (clientRuc && ![8, 11].includes(clientRuc.length)) {
    return jsonResponse({ ok: false, message: "El RUC/DNI debe contener 8 u 11 dígitos." }, 400, origin);
  }

  if (quoteCode.length > 60) {
    return jsonResponse({ ok: false, message: "El código de cotización supera 60 caracteres." }, 400, origin);
  }

  // El intento se cuenta antes de comparar la clave.
  const attempt = await call("api_reservar_intento", { p_ip_hash: ipHash, p_name_id: nameId });
  if (!attempt) return unavailable();
  if (attempt.status !== "ok") return rateLimited(attempt, origin);

  const suppliedSecret = typeof body.shared_key === "string" ? body.shared_key : "";
  if (!suppliedSecret || !(await constantTimeEqual(suppliedSecret, sharedSecret))) {
    return jsonResponse({ ok: false, message: "Clave compartida incorrecta." }, 401, origin);
  }

  const result = await call("api_registrar_operacion", {
    p_request_id: requestId,
    p_ip_hash: ipHash,
    p_company_code: COMPANY_CODE,
    p_name_id: nameId,
    p_client_name: clientName,
    p_client_ruc: clientRuc || null,
    p_quote_code: quoteCode || null,
  });

  if (!result) return unavailable();

  switch (result.status) {
    case "created":
    case "replayed":
      return jsonResponse(
        {
          ok: true,
          record_id: result.record_id,
          created_at: result.created_at,
          worker: result.name_id,
          replayed: result.status === "replayed",
        },
        result.status === "created" ? 201 : 200,
        origin,
      );
    case "rate_limited":
      return rateLimited(result, origin);
    case "conflict":
      return jsonResponse({ ok: false, message: "Esta solicitud ya se registró con otros datos." }, 409, origin);
    case "worker_not_allowed":
      return jsonResponse(
        { ok: false, message: "El identificador no está habilitado en el padrón de Santa Clara." },
        403,
        origin,
      );
    case "company_not_allowed":
      return jsonResponse(
        { ok: false, message: "La empresa no está habilitada para registrar operaciones." },
        503,
        origin,
      );
    default:
      return unavailable();
  }
}

Deno.serve(async (request: Request) => {
  const origin = request.headers.get("origin");
  try {
    return await handle(request, origin);
  } catch {
    console.error("Error no controlado en registrar-operacion.");
    return jsonResponse({ ok: false, message: "No se pudo completar la solicitud." }, 500, origin);
  }
});
