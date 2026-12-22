# Plan de reversión – Fase 2

Revertir en orden inverso al despliegue. Ningún paso borra filas de `operations`.

| Paso | Qué se revierte | Cómo |
|---|---|---|
| 1 | Formulario | Revertir en GitHub el Pull Request de la fase 2 |
| 2 | Edge Function | Redesplegar la versión 1 (`registrar-operacion.index.ts` original) |
| 3 | Base de datos | Ejecutar el script siguiente, **solo después** del paso 2 |
| 4 | Secreto | Eliminar `RATE_LIMIT_PEPPER` (opcional) |

Normalmente bastan los pasos 1 y 2: la versión 1 funciona aunque el script 03 siga aplicado. El formulario debe revertirse primero: con la función v1 seguiría registrando, pero su aviso «No se duplicará» no sería cierto.

Si el problema es un límite demasiado estricto, basta con ajustarlo:

```sql
update app_private.rate_limit_policies set enabled = false where policy = 'clave_ip';
```

## Script de reversión

```sql
-- REVERSION 03
begin;
set local lock_timeout = '5s';
drop function if exists public.api_registrar_operacion(uuid, text, text, text, text, text, text);
drop function if exists public.api_reservar_intento(text, text);
drop function if exists public.api_estado_servicio(text);
drop schema if exists app_private cascade;
commit;
```

**Consecuencia:** se eliminan los contadores y los UUID procesados. Las operaciones se conservan, pero una solicitud antigua repetida ya no se reconocería. Haga una copia de seguridad antes.

## Comprobación posterior

1. `operations` conserva la misma cantidad de filas.
2. Existe `SC-OP-20261222-A7E2168A`.
3. El GET devuelve `database: connected`.
4. Verify JWT y RLS siguen activados.
