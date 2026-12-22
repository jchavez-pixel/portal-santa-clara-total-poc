-- ============================================================
-- TOTAL | PORTAL SANTA CLARA - TOTAL
-- 03 - IDEMPOTENCIA Y LIMITE DE INTENTOS
--
-- PROPUESTA. NO EJECUTAR SIN REVISION Y AUTORIZACION.
--
-- Es aditivo: no altera columnas, filas, politicas ni permisos de
-- companies, workers, user_profiles u operations.
-- Crea un esquema privado (app_private), que no expone la Data API,
-- y tres funciones que solo puede ejecutar service_role.
--
-- Unico efecto sobre operations: una tabla nueva la referencia con
-- una clave foranea, lo que toma un bloqueo breve al crearla.
-- ============================================================

begin;

set local lock_timeout = '5s';

-- 1. ESQUEMA PRIVADO
create schema app_private;
revoke all on schema app_private from public, anon, authenticated, service_role;

-- 2. LIMITES CONFIGURABLES
create table app_private.rate_limit_policies (
    policy text primary key,
    description text not null,
    max_hits integer not null check (max_hits > 0),
    window_seconds integer not null check (window_seconds between 10 and 86400),
    enabled boolean not null default true
);

insert into app_private.rate_limit_policies (policy, description, max_hits, window_seconds) values
    ('solicitudes_ip',             'Todas las solicitudes desde una IP',                  300,   600),
    ('clave_ip',                   'Claves incorrectas desde una IP',                      50,   900),
    ('clave_ip_trabajador',        'Claves incorrectas por IP e identificador declarado',   5,   900),
    ('padron_ip',                  'Identificadores no habilitados desde una IP',          20,   900),
    ('operaciones_trabajador',     'Operaciones nuevas por trabajador en 10 minutos',      10,   600),
    ('operaciones_trabajador_dia', 'Operaciones nuevas por trabajador en 24 horas',        60, 86400),
    ('operaciones_empresa',        'Operaciones nuevas por empresa en una hora',          300,  3600);

-- 3. CONTADORES PERSISTENTES (ventana fija)
-- subject nunca contiene una IP: llega como HMAC desde la Edge Function.
create table app_private.rate_limit_counters (
    policy text not null references app_private.rate_limit_policies(policy) on delete cascade,
    subject text not null,
    window_start timestamptz not null,
    hits integer not null,
    primary key (policy, subject, window_start)
);

create index rate_limit_counters_window_idx
    on app_private.rate_limit_counters (window_start);

-- 4. SOLICITUDES PROCESADAS (idempotencia)
-- La clave primaria impide procesar dos veces el mismo request_id.
create table app_private.operation_requests (
    request_id uuid primary key,
    operation_id uuid not null unique
        references public.operations(id) on delete cascade
        deferrable initially deferred,
    fingerprint text not null,
    identity_level text not null default 'clave_compartida'
        check (identity_level in ('clave_compartida', 'individual')),
    created_at timestamptz not null default now()
);

alter table app_private.rate_limit_policies enable row level security;
alter table app_private.rate_limit_counters enable row level security;
alter table app_private.operation_requests enable row level security;

revoke all on all tables in schema app_private
    from public, anon, authenticated, service_role;

-- 5. FUNCIONES INTERNAS
-- Suma un uso de forma atomica. Devuelve 0 si esta permitido o los
-- segundos de espera si se alcanzo el limite.
create function app_private.consume(p_policy text, p_subject text)
returns integer
language plpgsql
volatile
set search_path = ''
as $function$
declare
    v_policy app_private.rate_limit_policies%rowtype;
    v_now timestamptz := clock_timestamp();
    v_start timestamptz;
    v_hits integer;
begin
    select * into v_policy
    from app_private.rate_limit_policies
    where policy = p_policy;

    if not found then
        raise exception 'Politica de limite no configurada';
    end if;

    if not v_policy.enabled then
        return 0;
    end if;

    v_start := to_timestamp(
        floor(extract(epoch from v_now) / v_policy.window_seconds) * v_policy.window_seconds
    );

    insert into app_private.rate_limit_counters as c (policy, subject, window_start, hits)
    values (p_policy, p_subject, v_start, 1)
    on conflict (policy, subject, window_start) do update
        set hits = c.hits + 1
        where c.hits < v_policy.max_hits
    returning c.hits into v_hits;

    if v_hits is not null then
        return 0;
    end if;

    return greatest(
        1,
        ceil(extract(epoch from (v_start + make_interval(secs => v_policy.window_seconds) - v_now)))::integer
    );
end
$function$;

-- Devuelve un uso reservado cuando la clave resulto correcta.
create function app_private.release(p_policy text, p_subject text)
returns void
language sql
volatile
set search_path = ''
as $function$
    update app_private.rate_limit_counters as c
    set hits = greatest(c.hits - 1, 0)
    from app_private.rate_limit_policies as p
    where p.policy = p_policy
      and c.policy = p_policy
      and c.subject = p_subject
      and c.window_start = to_timestamp(
          floor(extract(epoch from clock_timestamp()) / p.window_seconds) * p.window_seconds
      );
$function$;

-- 6. FUNCIONES PARA LA EDGE FUNCTION

-- Comprobacion de servicio (GET).
create function public.api_estado_servicio(p_ip_hash text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $function$
declare
    v_wait integer;
begin
    v_wait := app_private.consume('solicitudes_ip', p_ip_hash);
    if v_wait > 0 then
        return jsonb_build_object('status', 'rate_limited', 'retry_after', v_wait);
    end if;
    return jsonb_build_object('status', 'ok');
end
$function$;

-- Se llama ANTES de comparar la clave. Reserva un intento; si la clave
-- es correcta, api_registrar_operacion lo devuelve. Asi, solicitudes
-- simultaneas no pueden probar mas claves que las permitidas.
create function public.api_reservar_intento(p_ip_hash text, p_name_id text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $function$
declare
    v_wait integer;
begin
    v_wait := app_private.consume('solicitudes_ip', p_ip_hash);
    if v_wait > 0 then
        return jsonb_build_object('status', 'rate_limited', 'retry_after', v_wait);
    end if;

    v_wait := app_private.consume('clave_ip', p_ip_hash);
    if v_wait > 0 then
        return jsonb_build_object('status', 'rate_limited', 'retry_after', v_wait);
    end if;

    v_wait := app_private.consume('clave_ip_trabajador', p_ip_hash || '|' || p_name_id);
    if v_wait > 0 then
        -- Un solo identificador no debe agotar el cupo de toda la conexion.
        perform app_private.release('clave_ip', p_ip_hash);
        return jsonb_build_object('status', 'rate_limited', 'retry_after', v_wait);
    end if;

    -- Limpieza ocasional y acotada de contadores vencidos.
    if random() < 0.02 then
        delete from app_private.rate_limit_counters
        where ctid = any (array(
            select c.ctid
            from app_private.rate_limit_counters as c
            where c.window_start < now() - interval '2 days'
            limit 500
            for update skip locked
        ));
    end if;

    return jsonb_build_object('status', 'ok');
end
$function$;

-- Se llama solo DESPUES de validar la clave compartida.
-- Idempotencia, padron, limites e insercion en una sola transaccion.
create function public.api_registrar_operacion(
    p_request_id uuid,
    p_ip_hash text,
    p_company_code text,
    p_name_id text,
    p_client_name text,
    p_client_ruc text,
    p_quote_code text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $function$
declare
    v_company public.companies%rowtype;
    v_worker public.workers%rowtype;
    v_fingerprint text;
    v_previous record;
    v_operation_id uuid := gen_random_uuid();
    v_record_id text;
    v_created_at timestamptz;
    v_wait integer;
    v_policy text;
    v_subject text;
begin
    if p_request_id is null then
        raise exception 'request_id obligatorio';
    end if;

    perform app_private.release('clave_ip', p_ip_hash);
    perform app_private.release('clave_ip_trabajador', p_ip_hash || '|' || p_name_id);

    v_fingerprint := encode(sha256(convert_to(
        jsonb_build_array(p_company_code, p_name_id, p_client_name, p_client_ruc, p_quote_code)::text,
        'UTF8'
    )), 'hex');

    -- a. Solicitud ya procesada: devolver la operacion original.
    select r.fingerprint, o.record_id, o.created_at, o.name_id
    into v_previous
    from app_private.operation_requests as r
    join public.operations as o on o.id = r.operation_id
    where r.request_id = p_request_id;

    if found then
        if v_previous.fingerprint <> v_fingerprint then
            return jsonb_build_object('status', 'conflict');
        end if;
        return jsonb_build_object(
            'status', 'replayed',
            'record_id', v_previous.record_id,
            'created_at', v_previous.created_at,
            'name_id', v_previous.name_id
        );
    end if;

    -- b. Empresa y trabajador, siempre desde la base de datos.
    select * into v_company
    from public.companies
    where code = p_company_code and active;

    if not found then
        return jsonb_build_object('status', 'company_not_allowed');
    end if;

    select * into v_worker
    from public.workers
    where company_id = v_company.id and name_id = p_name_id and active;

    if not found then
        v_wait := app_private.consume('padron_ip', p_ip_hash);
        if v_wait > 0 then
            return jsonb_build_object('status', 'rate_limited', 'retry_after', v_wait);
        end if;
        return jsonb_build_object('status', 'worker_not_allowed');
    end if;

    -- c. Reservar el request_id. Si otra solicitud igual esta en curso,
    --    PostgreSQL espera a que termine y aqui no se inserta nada.
    insert into app_private.operation_requests (request_id, operation_id, fingerprint)
    values (p_request_id, v_operation_id, v_fingerprint)
    on conflict (request_id) do nothing;

    if not found then
        select r.fingerprint, o.record_id, o.created_at, o.name_id
        into strict v_previous
        from app_private.operation_requests as r
        join public.operations as o on o.id = r.operation_id
        where r.request_id = p_request_id;

        if v_previous.fingerprint <> v_fingerprint then
            return jsonb_build_object('status', 'conflict');
        end if;
        return jsonb_build_object(
            'status', 'replayed',
            'record_id', v_previous.record_id,
            'created_at', v_previous.created_at,
            'name_id', v_previous.name_id
        );
    end if;

    -- d. Limites de volumen: solo cuentan operaciones nuevas. Si se
    --    alcanza uno, se libera el request_id para poder reintentar.
    for v_policy, v_subject in
        values
            ('operaciones_trabajador', v_worker.id::text),
            ('operaciones_trabajador_dia', v_worker.id::text),
            ('operaciones_empresa', v_company.id::text)
    loop
        v_wait := app_private.consume(v_policy, v_subject);
        if v_wait > 0 then
            delete from app_private.operation_requests where request_id = p_request_id;
            return jsonb_build_object('status', 'rate_limited', 'retry_after', v_wait);
        end if;
    end loop;

    -- e. Insertar la operacion. La fecha del codigo usa la hora de Lima.
    v_record_id := 'SC-OP-'
        || to_char(now() at time zone 'America/Lima', 'YYYYMMDD')
        || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));

    insert into public.operations (
        id, record_id, company_id, company_code, company_name,
        name_id, worker_name, quote_code, client_name, client_ruc,
        status, payload, source_channel
    )
    values (
        v_operation_id, v_record_id, v_company.id, v_company.code, v_company.name,
        v_worker.name_id, v_worker.full_name, p_quote_code, p_client_name, p_client_ruc,
        'Registrada', '{"source": "github-pages-poc", "test": true}'::jsonb, 'github-pages'
    )
    returning created_at into v_created_at;

    return jsonb_build_object(
        'status', 'created',
        'record_id', v_record_id,
        'created_at', v_created_at,
        'name_id', v_worker.name_id
    );
end
$function$;

-- 7. PRIVILEGIOS MINIMOS
revoke all on all functions in schema app_private
    from public, anon, authenticated, service_role;

revoke all on function public.api_estado_servicio(text)
    from public, anon, authenticated;
revoke all on function public.api_reservar_intento(text, text)
    from public, anon, authenticated;
revoke all on function public.api_registrar_operacion(uuid, text, text, text, text, text, text)
    from public, anon, authenticated;

grant execute on function public.api_estado_servicio(text) to service_role;
grant execute on function public.api_reservar_intento(text, text) to service_role;
grant execute on function public.api_registrar_operacion(uuid, text, text, text, text, text, text) to service_role;

commit;

-- 8. VERIFICACION: las 15 filas deben devolver true.
with f(nombre) as (
    values
        ('public.api_estado_servicio(text)'),
        ('public.api_reservar_intento(text, text)'),
        ('public.api_registrar_operacion(uuid, text, text, text, text, text, text)')
)
select 'service_role ejecuta ' || nombre as check_name,
       has_function_privilege('service_role', nombre, 'EXECUTE') as expected_true
from f
union all
select 'anon NO ejecuta ' || nombre,
       not has_function_privilege('anon', nombre, 'EXECUTE')
from f
union all
select 'authenticated NO ejecuta ' || nombre,
       not has_function_privilege('authenticated', nombre, 'EXECUTE')
from f
union all
select rol || ' NO usa app_private',
       not has_schema_privilege(rol, 'app_private', 'USAGE')
from (values ('anon'), ('authenticated'), ('service_role')) as r(rol)
union all
select 'RLS activo en ' || c.relname, c.relrowsecurity
from pg_class as c
where c.relnamespace = 'app_private'::regnamespace and c.relkind = 'r'
order by check_name;
