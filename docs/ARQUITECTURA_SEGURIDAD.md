# Arquitectura de seguridad – Portal Santa Clara (POC)

**Estado: propuesta. Nada de lo descrito está ejecutado ni desplegado.** Un responsable técnico debe revisarla antes de aplicarla. Solo datos ficticios.

## Resumen

| Mejora | Estado | Requiere |
|---|---|---|
| Control de duplicados | Código listo y probado en local | Script 03, función v2, `index.html` |
| Límite de intentos | Código listo y probado en local | Script 03, función v2, secreto `RATE_LIMIT_PEPPER` |
| Identidad individual | Diseño; requiere decisión | Script 04 y formulario de ingreso (fase B) |
| Retiro de claves heredadas | Diseño; depende de la identidad | Fase C |
| Copias de seguridad | Procedimiento propuesto | Equipo y carpeta privada de la empresa |

## 1. Control de duplicados

1. El formulario genera un UUID por operación y lo conserva en memoria hasta confirmar el resultado.
2. `app_private.operation_requests` tiene ese UUID como clave primaria. PostgreSQL impide procesarlo dos veces, incluso con envíos simultáneos.
3. Si el UUID ya existe con los mismos datos, se devuelve el código original (HTTP 200, `replayed: true`).
4. Si existe con otros datos, se responde 409 y no se guarda nada.
5. La solicitud y la operación se guardan en la misma transacción: se crean ambas o ninguna.

`quote_code` y `name_id` no son únicos: pueden repetirse legítimamente. Los registros anteriores siguen siendo válidos y no necesitan UUID.

**Riesgo que permanece:** si se recarga la página sin haber recibido respuesta, el UUID se pierde. El formulario pide confirmación antes de salir.

## 2. Límite de intentos

Los límites están en `app_private.rate_limit_policies` y los contadores persisten en PostgreSQL.

| Política | Se cuenta por | Límite inicial |
|---|---|---|
| `clave_ip_trabajador` | IP + identificador declarado | 5 claves erróneas / 15 min |
| `clave_ip` | IP | 50 claves erróneas / 15 min |
| `padron_ip` | IP | 20 identificadores no habilitados / 15 min |
| `solicitudes_ip` | IP | 300 solicitudes / 10 min |
| `operaciones_trabajador` | Trabajador validado | 10 nuevas / 10 min |
| `operaciones_trabajador_dia` | Trabajador validado | 60 nuevas / 24 h |
| `operaciones_empresa` | Empresa validada | 300 nuevas / hora |

- **Conexión compartida:** cinco errores pausan solo ese identificador en esa IP; los demás trabajadores continúan.
- **Intentos simultáneos:** el intento se cuenta antes de comparar la clave y se devuelve si era correcta.
- **Origen de los datos:** la empresa la fija el servidor y el trabajador se valida en `workers`. La IP sale de `cf-connecting-ip`; se ignora `x-forwarded-for`, que el cliente puede enviar.
- **Privacidad:** la IP se guarda como HMAC, nunca legible.
- **Respuesta:** HTTP 429 con `Retry-After`.

Ajuste sin redesplegar, desde el SQL Editor:

```sql
update app_private.rate_limit_policies set max_hits = 20
where policy = 'operaciones_trabajador';
```

**Riesgos que permanecen**

- Debe confirmarse en Supabase que la función recibe `cf-connecting-ip`. Si no llega, todos comparten un contador: es motivo de reversión.
- Alguien dentro de la misma red puede agotar el cupo de esa IP hasta 15 minutos.
- La ventana es fija: en el cambio de ventana puede admitirse hasta el doble del límite.
- Más de cinco envíos simultáneos del mismo trabajador pueden recibir una pausa, sin duplicar.
- No sustituye una protección contra ataques distribuidos.

## 3. Identidad individual

La clave compartida es una barrera de acceso de la empresa. **No identifica a la persona.**

| Opción | Ventajas | Desventajas |
|---|---|---|
| **Supabase Auth con alias interno (recomendada)** | Contraseñas, sesiones y JWT ya resueltos; sin correo corporativo; mantiene Verify JWT | Requiere alta de usuarios y pantalla de ingreso |
| PIN individual con hash propio | Fácil de usar | Un PIN corto es adivinable; hay que construir sesiones, bloqueo y recuperación |
| Código por SMS | Sin contraseña | Tiene costo |
| Clave compartida | Ya existe | No identifica ni permite revocar a una persona |

**Funcionamiento propuesto**

1. Un administrador crea el usuario con un alias, por ejemplo `sc-00125@<subdominio-de-la-empresa>`, ya confirmado y sin envío de correo. El registro público queda desactivado.
2. El trabajador ingresa su identificador y una contraseña individual. El formulario forma el alias.
3. La función valida la sesión y obtiene el trabajador desde la base. Deja de confiar en el `name_id` escrito.
4. Durante la transición se exige además la clave compartida.

Tabla nueva prevista para un script 04, aún no preparado:

```sql
create table app_private.worker_identities (
    user_id uuid primary key references auth.users(id) on delete cascade,
    worker_id uuid not null unique references public.workers(id),
    active boolean not null default true,
    created_at timestamptz not null default now()
);
```

- **Revocación:** `active = false`; se comprueba en cada operación, con efecto inmediato.
- **Recuperación:** el administrador verifica la identidad por un canal interno y asigna una contraseña temporal. No hay recuperación por correo.
- **Hash:** Supabase Auth guarda el hash; nunca se almacena la contraseña.
- **Permisos:** estos usuarios no tendrían fila en `user_profiles`, por lo que las políticas RLS actuales no les muestran datos.

**Riesgos que permanecen:** préstamo de contraseñas y dependencia de un administrador para altas y bajas. Debe confirmarse que Supabase acepta el subdominio elegido.

## 4. Modernización JWT

Supabase anuncia el retiro de `anon` y `service_role` para comienzos de 2027, sin fecha exacta.

**Punto por verificar:** la documentación oficial se contradice.

- [Authorization headers](https://supabase.com/docs/guides/functions/auth-headers): Verify JWT acepta claves publicables y JWT con firma asimétrica.
- [Migración de claves](https://supabase.com/docs/guides/getting-started/migrating-to-new-api-keys): la clave publicable no es un JWT, no debe ir en `Authorization` y pide desactivar Verify JWT.

**Solución propuesta:** no usar la clave publicable como JWT. Con la identidad de la fase B:

- `apikey`: clave publicable, que identifica la aplicación.
- `Authorization: Bearer`: JWT real de la sesión del trabajador.
- **Verify JWT sigue activado.** La función valida además la sesión y el trabajador.

| Paso | Acción | Reversión |
|---|---|---|
| 1 | Función v2: usa la clave secreta nueva y, si falta, la heredada | Redesplegar v1 |
| 2 | Activar la identidad individual | Volver al formulario anterior |
| 3 | Cambiar `anon` por la clave publicable en `config.js` | Revertir el commit |
| 4 | Probar con Verify JWT activado | – |
| 5 | Desactivar las claves heredadas; la documentación indica que es reversible | Reactivarlas |

No se debe revocar el secreto JWT heredado antes de completar el paso 5. Si Supabase retira las claves antes de la fase B, el portal dejará de funcionar.

**Compatibilidad:** Supabase Auth y las claves nuevas están disponibles en el plan Free.

## 5. Copias de seguridad

El plan Free no incluye copias automáticas; Supabase recomienda exportar periódicamente y guardar fuera de la plataforma. Además, puede pausar proyectos con poca actividad en 7 días.

**Estrategia**

- Esquema: los scripts SQL numerados.
- Datos: exportación diaria con `pg_dump`, y otra antes de cada cambio de SQL.
- Retención sugerida: 7 diarias, 4 semanales y 3 mensuales.
- Destino: carpeta privada de la empresa con acceso restringido. **Nunca en GitHub.**
- Cifrado antes de copiar y contraseña en el gestor de la empresa.

**Exportación en Windows.** Requiere el cliente de PostgreSQL, de versión igual o superior a la del servidor. Los datos de conexión están en **Connect > Session pooler**. La contraseña se guarda en `%APPDATA%\postgresql\pgpass.conf`, no en el comando:

```powershell
$fecha = Get-Date -Format "yyyyMMdd_HHmm"
pg_dump --host=<HOST_POOLER> --port=5432 --username=postgres.jlcwxjstxpzrhjgokfwj `
  --dbname=postgres --format=custom --data-only --no-password `
  --schema=public --schema=app_private --file="<CARPETA_PRIVADA>\santa_clara_$fecha.dump"
if ($LASTEXITCODE -ne 0) { throw "La copia falló" }
```

Se programa con el Programador de tareas. El equipo debe estar encendido.

**Recuperación, siempre en un proyecto NUEVO**

1. Crear un proyecto vacío. El plan Free admite dos activos.
2. Ejecutar los scripts 01, 02 y 03.
3. Vaciar los datos iniciales **solo en el proyecto nuevo**:
   ```sql
   truncate public.companies, public.workers, public.user_profiles, public.operations,
     app_private.rate_limit_policies, app_private.rate_limit_counters,
     app_private.operation_requests;
   ```
4. Restaurar: `pg_restore --data-only --single-transaction --dbname=<CONEXION_NUEVA> archivo.dump`
5. Comparar la cantidad de filas y un `record_id` conocido.
6. Redesplegar la función, volver a crear los secretos y actualizar `config.js`.

La copia no incluye secretos, Edge Functions ni usuarios de Supabase Auth. Antes de la fase B habrá que ampliarla para incluir los usuarios.

Se recomienda una prueba de recuperación mensual. Pérdida máxima esperada: 24 horas.

## 6. Permisos

- `anon` y `authenticated` no reciben permisos nuevos.
- `service_role` solo recibe ejecución de tres funciones; no accede a `app_private`.
- Las tres funciones son `SECURITY DEFINER`, con `search_path` vacío.
- RLS y Verify JWT no cambian.
- Tras estabilizar la v2 se podrían retirar a `service_role` los permisos directos sobre las tablas. No se incluye porque impediría volver a la v1.

## 7. Publicación

El repositorio es público y GitHub Pages sirve el contenido de `main`. Antes de fusionar conviene decidir si `docs/` y `supabase/` deben quedar en un repositorio privado.
