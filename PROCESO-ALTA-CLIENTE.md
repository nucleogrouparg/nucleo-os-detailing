# Proceso para dar de alta un cliente nuevo

De lo mínimo indispensable (el cliente ya puede operar el panel) a lo
completo (panel + Bot Admin de WhatsApp + todas las integraciones
opcionales). Cada nivel es usable por sí solo — no hace falta llegar al
final para que el cliente ya esté operativo.

Checklist verificado contra el código real de `nucleo-os-detailing` y
`rdetail-bot` (diciembre 2026). Si algo de esto deja de ser cierto porque
el código cambió, actualizar este archivo en el mismo PR que lo cambia.

---

## Nivel 0 — Mínimo: el cliente ya puede operar el panel

1. **Alta del cliente**: System → Clientes → "+ Agregar cliente"
   (`frontend/app.html`). Pide como mínimo el nombre del negocio y un
   primer servicio con precio — el resto (zona, teléfono, dirección,
   horario de atención, logo y colores de marca) es opcional y se puede
   completar después.
2. El alta deja un `client_id` — anotalo, lo vas a necesitar más abajo
   para el bot.
3. **Invitar al dueño**: se hace en el mismo flujo de alta (pide el email
   del dueño) — manda la invitación por mail y lo asigna como `dueno` de
   ese cliente. Si en vez de invitar a alguien nuevo querés sumar a un
   dueño que ya tiene cuenta en otro cliente, usá "Usuarios y accesos"
   (ver Nivel 1).
4. Confirmar que el dueño puede entrar y ve Calendario, Caja y Precios con
   su propio login.

Con esto el cliente ya puede cargar turnos, cobrar, registrar gastos y
ver sus números — el panel funciona completo a este nivel.

## Nivel 1 — Más de una persona operando

5. **Sumar personal**: "Usuarios y accesos" (`frontend/usuarios-system.html`,
   pantalla admin) o, si lo hace el propio dueño, desde Configuración del
   cliente (`frontend/configuracion.html`) → invita y asigna al cliente.
6. **Matriz de permisos** (si no todos tienen que ver/hacer lo mismo):
   desde esas mismas pantallas, botón "Permisos" → `frontend/permisos.html`
   → toggles Ver/Acciones por sección.
   - ⚠️ Hoy el enforcement real cubre Movimientos, Calendario, Precios,
     Pauta y Alertas. **Resumen, Métricas y la lista de Clientes todavía
     no lo respetan del todo** (leen directo por RLS) — si a un empleado
     le restringís esas 3 secciones, puede que igual vea algo por ese
     camino. No depender de la matriz para esconder esas 3 pantallas
     todavía.

## Nivel 2 — Costos y números más precisos (opcional)

7. **Costos fijos**: Números (`frontend/numeros.html`) → plantillas de
   gastos fijos (alquiler, sueldos fijos, etc.) vía `api/gastos-fijos.js`.
   Es la forma preferida hoy. El campo viejo (`costos_fijos_mensuales` en
   la ficha del cliente) sigue existiendo como fallback, pero si hay
   plantillas cargadas, esas mandan. Sin ninguna de las dos, el panel
   simplemente no muestra ese número — no bloquea nada.

## Nivel 3 — Integraciones opcionales del panel

8. **Google Calendar del cliente** (espejo de los turnos en SU propio
   Google Calendar): Configuración del cliente
   (`frontend/configuracion.html`) → card "Integraciones" → "Conectar".
   El cliente conecta su propia cuenta de Google. Es 100% opcional y no
   bloqueante: si no está conectado, o si falla, los turnos se siguen
   creando igual en el panel.
9. **Meta Ads / Pauta**:
   - Cargar `Ad Account` y `Page ID` — en la ficha del cliente (alta o
     edición, System → Clientes) o después, directo en Pauta
     (`frontend/pauta.html`).
   - Si el cliente tiene **su propio portafolio comercial de Meta** (no
     el de Núcleo), hay un trámite de socio aparte: compartir la cuenta
     publicitaria con el portafolio de Núcleo, Y asignar el Instagram/la
     página a `nucleo-api` en Usuarios del sistema (si no, la cuenta
     publicitaria anda pero Instagram da "does not exist"). Si necesitás
     el paso a paso detallado de esto, está en la memoria
     `meta-conectar-cuenta-de-cliente` — pedímelo y te lo copio.
   - ⚠️ El token de acceso de Meta (`META_ACCESS_TOKEN`) es **una sola
     variable global del servidor (Vercel)**, no algo por cliente. Si
     falta o venció, la pauta deja de andar para TODOS los clientes, no
     solo el nuevo — no es parte de la alta de cada cliente, es
     mantenimiento aparte.
   - Configurar objetivo/presupuesto de pauta en `pauta.html` si van a
     usar los resúmenes y recomendaciones de pauta inteligente.

## Nivel 4 — Bot Admin de WhatsApp (servicio completo)

Hace falta tener el `client_id` del Nivel 0 antes de arrancar esto. El
orden importa (cada paso depende del anterior):

10. **Generar el `bot_api_key`** del cliente. Hoy esto es **manual, por
    SQL directo en Supabase** — no hay botón en el panel todavía:
    ```sql
    update clients
    set bot_api_key = encode(gen_random_bytes(24), 'hex')
    where id = '<client_id>';
    ```
    Guardá ese valor, lo necesitás en el paso 14.
11. **Crear el perfil de usuario de Anthropic** (una sola vez por
    cliente, para separar su gasto de IA del resto):
    ```bash
    curl https://api.anthropic.com/v1/user_profiles \
      -H "x-api-key: LA-KEY-DE-NUCLEO" \
      -H "anthropic-version: 2023-06-01" \
      -H "content-type: application/json" \
      -d '{"access_type":"application","external_user_details":{"reference_id":"<slug-del-cliente>"}}'
    ```
    Guardá el `id` (`uprof_...`) que devuelve, lo necesitás en el paso 14.
12. **Crear la instancia de Evolution** (en `rdetail-bot`):
    ```bash
    CLIENTE=<slug> ./infra/crear-instancia.sh
    ```
    Escaneá el QR con el WhatsApp del negocio (teléfono a mano, el QR
    vence rápido) y agregá ese número al grupo interno del cliente.
13. **Vincular el grupo**:
    ```bash
    CLIENTE=<slug> NOMBRE="Nombre exacto del grupo" ./infra/buscar-grupo.sh
    ```
    (si `clientes/<slug>/config.json` no existe todavía, copiá
    `config.ejemplo.json` a esa ruta primero, aunque sea vacío).
14. **Completar `clientes/<slug>/config.json` a mano**: `duenoJid`,
    `personas` (incluyendo al dueño), `anthropicUserProfileId` (paso 11),
    y `nucleo.baseUrl` / `nucleo.apiKey` (paso 10) / `nucleo.clientId`
    (paso 1). `grupoJid` ya lo completó el paso 13.
15. **Deploy**:
    ```bash
    CLIENTE=<slug> ./infra/deploy.sh
    ```
    ⚠️ Esto reinicia n8n — afecta a TODOS los clientes que corren en esa
    instancia, no solo al nuevo. Avisar antes de correrlo si hay otros
    bots activos en ese momento.

## Nivel 5 — Verificación de punta a punta

16. En el grupo real: cargar un turno de prueba, corregirlo citando el
    eco del bot, cancelarlo, y probar una consulta simple ("¿qué turnos
    hay hoy?") y una con métricas ("¿cuál es el servicio más pedido?").
17. Confirmar que el turno de prueba aparece bien en Calendario/Caja del
    panel.
18. Si conectaste Google Calendar (Nivel 3), confirmar que el turno de
    prueba también se refleja ahí.
19. Borrar/cancelar el turno de prueba para no dejar basura cargada.
20. Avisarle al cliente que ya puede usar el grupo de WhatsApp y el panel.

---

### Qué falta para que esto sea más autoservicio

- El `bot_api_key` (paso 10) no tiene botón en el panel — es el paso más
  manual y el más fácil de automatizar si se arma un endpoint para esto.
- Resumen, Métricas y Clientes (Nivel 1, paso 6) no respetan la matriz de
  permisos todavía — requiere extender RLS, no solo la API.
