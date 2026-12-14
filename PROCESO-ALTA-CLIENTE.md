# Proceso para dar de alta un cliente nuevo

Pasos para que el encargado cargue un cliente completo al sistema: panel +
Bot Admin de WhatsApp.

1. **Crear el cliente**: System → Clientes → "+ Agregar cliente". Cargar
   nombre del negocio y al menos un servicio con precio. Guardar el
   `client_id` que queda del alta.
2. **Invitar al dueño** (mismo flujo de alta, con su email) y confirmar que
   puede entrar y ve Calendario, Caja y Precios.
3. **Sumar al resto del personal**: "Usuarios y accesos" → invitar y
   asignar al cliente. Si hace falta, configurar permisos por sección
   desde el botón "Permisos".
4. **Cargar costos fijos** (alquiler, sueldos, etc.) en Números → plantillas
   de gastos fijos.
5. **Conectar Google Calendar del cliente** (opcional): Configuración del
   cliente → "Integraciones" → "Conectar".
6. **Conectar Meta Ads / Pauta** (opcional): cargar `Ad Account` y
   `Page ID` en la ficha del cliente o en Pauta. Si el cliente tiene su
   propio portafolio de Meta, hacer el trámite de socio aparte (compartir
   cuenta publicitaria + asignar Instagram/página a `nucleo-api`).
7. **Generar el `bot_api_key`** del cliente (por SQL en Supabase):
   ```sql
   update clients
   set bot_api_key = encode(gen_random_bytes(24), 'hex')
   where id = '<client_id>';
   ```
8. **Crear el perfil de usuario de Anthropic** del cliente:
   ```bash
   curl https://api.anthropic.com/v1/user_profiles \
     -H "x-api-key: LA-KEY-DE-NUCLEO" \
     -H "anthropic-version: 2023-06-01" \
     -H "content-type: application/json" \
     -d '{"access_type":"application","external_user_details":{"reference_id":"<slug-del-cliente>"}}'
   ```
   Guardar el `id` (`uprof_...`) que devuelve.
9. **Crear la instancia de Evolution** (en `rdetail-bot`):
   ```bash
   CLIENTE=<slug> ./infra/crear-instancia.sh
   ```
   Escanear el QR con el WhatsApp del negocio y agregar ese número al
   grupo interno del cliente.
10. **Vincular el grupo**:
    ```bash
    CLIENTE=<slug> NOMBRE="Nombre exacto del grupo" ./infra/buscar-grupo.sh
    ```
11. **Completar `clientes/<slug>/config.json`** a mano: `duenoJid`,
    `personas`, `anthropicUserProfileId` (paso 8), `nucleo.apiKey`
    (paso 7) y `nucleo.clientId` (paso 1).
12. **Deploy**:
    ```bash
    CLIENTE=<slug> ./infra/deploy.sh
    ```
    Avisar antes de correrlo si hay otros clientes con el bot activo (este
    paso reinicia n8n para todos).
13. **Probar en el grupo real**: cargar un turno de prueba, corregirlo,
    cancelarlo, y hacer una consulta simple y una con métricas. Confirmar
    que el turno de prueba se ve bien en el panel y borrarlo.
14. **Avisarle al cliente** que ya puede usar el grupo de WhatsApp y el
    panel.
