# Plan de pruebas – Fase 2

Solo datos ficticios: `SC-00125` a `SC-00127` y `CLIENTE FICTICIO`.

## A. Pruebas locales

Entorno desechable: PostgreSQL 16, scripts 01 y 02 originales, un registro previo y la función v2 en Deno. No se conectó a Supabase.

| Área | Comprobación | Resultado |
|---|---|---|
| SQL | El script 03 no altera la definición de `public` ni las filas | Correcto |
| SQL | Las 15 verificaciones de permisos y RLS devuelven true | Correcto |
| Duplicados | Repetir una solicitud devuelve el código original | Correcto |
| Duplicados | 20 envíos simultáneos con el mismo UUID crean 1 fila | Correcto |
| Duplicados | Mismo UUID con otros datos: 409 | Correcto |
| Duplicados | Misma cotización y trabajador con UUID distinto: 2 operaciones | Correcto |
| Compatibilidad | El formulario actual, sin UUID, sigue registrando | Correcto |
| Límites | 5 claves erróneas y luego 429; otro trabajador de la misma IP continúa | Correcto |
| Límites | 80 claves simultáneas: solo se evalúan 50 | Correcto |
| Límites | Límites por trabajador y padrón; ajuste sin redesplegar | Correcto |
| Límites | Falsificar `x-forwarded-for` no evade el control | Correcto |
| Seguridad | `anon` y `authenticated` no ejecutan las funciones; no hay IP ni claves en tablas o logs | Correcto |
| Formulario | Respuesta perdida, reintento y doble envío: una sola operación | Correcto |
| Reversión | El script de reversión deja `public` como antes | Correcto |
| Recuperación | Copia y restauración en una base nueva con las mismas filas | Correcto |

**No probado:** Supabase real (PostgreSQL gestionado, puerta de enlace, `cf-connecting-ip`, claves nuevas), la tarea de Windows y la fase B.

## B. Pruebas en Supabase, tras la autorización

Orden: copia de seguridad, script 03, secreto, función v2, formulario.

| N.º | Prueba | Resultado esperado |
|---|---|---|
| 1 | Verificación final del script 03 | 15 filas en true |
| 2 | Contar `operations` y buscar `SC-OP-20261222-A7E2168A` | Sin cambios |
| 3 | GET desde el portal | 200, `database: connected` |
| 4 | Revisar el log de la función | **No** aparece «IP de origen no disponible» |
| 5 | Registro con el formulario actual | 201 |
| 6 | Registro con el formulario nuevo | 201 |
| 7 | Cortar la red tras enviar y reintentar | Mismo código; 1 fila |
| 8 | Seis claves erróneas con `SC-00127` | Cinco 401 y un 429 |
| 9 | Registro con `SC-00126` desde la misma red | 201 |
| 10 | Verify JWT | Activado; sin `Authorization` responde 401 |

**Detener y revertir** si falla cualquiera de las pruebas 1 a 5 o si aparece el aviso de IP no disponible.
