# Proceso para dar de alta un cliente nuevo

Separado en lo que el encargado hace **con el cliente** y lo que es
**trabajo interno de Núcleo** (sin que el cliente esté ni se entere). El
orden entre las dos columnas importa en los puntos marcados.

## Con el cliente

1. **Alta del cliente**: pedirle nombre del negocio y al menos un servicio
   con precio. Cargarlo en System → Clientes → "+ Agregar cliente".
   Guardar el `client_id` que queda del alta.
2. **Invitar al dueño** por mail (mismo flujo de alta) y confirmar que
   puede entrar y ve Calendario, Caja y Precios.
3. **Sumar al resto del personal** del cliente: "Usuarios y accesos" →
   invitar y asignar. Configurar permisos por sección si hace falta.
4. Si el cliente quiere cargar **costos fijos** (alquiler, sueldos, etc.),
   pedirle los montos y cargarlos en Números.
5. Si quiere **Google Calendar**: que el cliente conecte su propia cuenta
   desde Configuración del cliente → "Integraciones" → "Conectar".
6. Si quiere **Meta Ads / Pauta**: pedirle `Ad Account` y `Page ID` (o
   coordinar el trámite de socio aparte si tiene su propio portafolio de
   Meta).
7. **Escanear el QR de WhatsApp** con el teléfono del negocio y agregar
   ese número al grupo interno del cliente. (Para esto, Núcleo ya tiene
   que haber creado la instancia de Evolution — ver Interno, paso 3.)
8. **Probar en el grupo real**: cargar un turno de prueba, corregirlo,
   cancelarlo, hacer una consulta simple y una con métricas, confirmar que
   se ve bien en el panel, y borrarlo.
9. **Avisarle al cliente** que ya puede usar el grupo de WhatsApp y el
   panel.

## Interno (solo Núcleo)

1. **Generar el `bot_api_key`** del cliente, por SQL en Supabase:
   ```sql
   update clients
   set bot_api_key = encode(gen_random_bytes(24), 'hex')
   where id = '<client_id>';
   ```
2. **Crear el perfil de usuario de Anthropic** del cliente:
   ```bash
   curl https://api.anthropic.com/v1/user_profiles \
     -H "x-api-key: LA-KEY-DE-NUCLEO" \
     -H "anthropic-version: 2023-06-01" \
     -H "content-type: application/json" \
     -d '{"access_type":"application","external_user_details":{"reference_id":"<slug-del-cliente>"}}'
   ```
3. **Crear la instancia de Evolution** (en `rdetail-bot`):
   ```bash
   CLIENTE=<slug> ./infra/crear-instancia.sh
   ```
   Después de esto, el cliente escanea el QR (ver Con el cliente, paso 7).
4. **Vincular el grupo**:
   ```bash
   CLIENTE=<slug> NOMBRE="Nombre exacto del grupo" ./infra/buscar-grupo.sh
   ```
5. **Completar `clientes/<slug>/config.json`** a mano: `duenoJid`,
   `personas`, `anthropicUserProfileId` (paso 2), `nucleo.apiKey`
   (paso 1) y `nucleo.clientId` (Con el cliente, paso 1).
6. **Deploy**:
   ```bash
   CLIENTE=<slug> ./infra/deploy.sh
   ```
   Avisar antes de correrlo si hay otros clientes con el bot activo (este
   paso reinicia n8n para todos).
