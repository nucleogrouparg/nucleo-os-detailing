# Proceso para dar de alta un cliente nuevo

Separado en lo que el encargado hace **con el cliente** y lo que es
**trabajo interno de Núcleo** (sin que el cliente esté ni se entere). El
orden entre las dos columnas importa en los puntos marcados.

Para que quede más claro qué va en cada lugar, cada paso tiene el ejemplo
de un cliente ficticio: **"BB Detail"**, con `slug` **`bb-detail`**.

## Orden real, de principio a fin

Las dos listas de acá abajo están separadas por tipo de tarea, pero en la
práctica se van alternando. Este es el orden real:

1. **Con el cliente, pasos 1 a 6** (alta, invitar al dueño, sumar
   personal, costos fijos, Google Calendar, Meta Ads) — no bloquean nada
   de lo que sigue, se pueden hacer tranquilo.
2. **Interno, pasos 1 a 4** (generar `bot_api_key`, crear perfil de
   Anthropic, crear la instancia de Evolution, completar la config).
3. **Con el cliente, paso 7** (escanear el QR y agregar el número al
   grupo) — recién acá, porque necesita la instancia ya creada.
4. **Interno, pasos 5 y 6** (vincular el grupo, deploy) — recién acá,
   porque necesitan que el bot ya esté adentro del grupo.
5. **Con el cliente, pasos 8 y 9** (probar en el grupo real, avisarle al
   cliente).

## Con el cliente

1. **Alta del cliente**: pedirle nombre del negocio y al menos un servicio
   con precio. Cargarlo en System → Clientes → "+ Agregar cliente".
   Guardar el `client_id` que queda del alta.
   > Ejemplo: negocio "BB Detail", servicio "Lavado premium" a $15.000.
   > Queda el `client_id`: `7f3c1a90-44d2-4b61-9e02-7a9b6ec0d821`.
2. **Invitar al dueño** por mail (mismo flujo de alta) y confirmar que
   puede entrar y ve Calendario, Caja y Precios.
   > Ejemplo: se invita a la dueña, Beatriz Benítez, con su mail.
3. **Sumar al resto del personal** del cliente: "Usuarios y accesos" →
   invitar y asignar. Configurar permisos por sección si hace falta.
   > Ejemplo: se suma también a Brian Gómez, el encargado del local.
4. Si el cliente quiere cargar **costos fijos** (alquiler, sueldos, etc.),
   pedirle los montos y cargarlos en Números.
   > Ejemplo: alquiler $200.000 + sueldo de Brian $180.000.
5. Si quiere **Google Calendar**: que el cliente conecte su propia cuenta
   desde Configuración del cliente → "Integraciones" → "Conectar".
   > Ejemplo: Beatriz conecta su Google Calendar personal.
6. Si quiere **Meta Ads / Pauta**: pedirle `Ad Account` y `Page ID` (o
   coordinar el trámite de socio aparte si tiene su propio portafolio de
   Meta).
   > Ejemplo: `Ad Account` = `act_1234567890`, `Page ID` = `987654321012345`.
7. **Escanear el QR de WhatsApp** con el teléfono del negocio y agregar
   ese número al grupo interno del cliente. (Para esto, Núcleo ya tiene
   que haber creado la instancia de Evolution — ver Interno, paso 3.)
   > Ejemplo: se escanea con el `+54 9 11 5555-6666` de BB Detail y se lo
   > agrega al grupo de WhatsApp "BB Detail - Turnos".
8. **Probar en el grupo real**: cargar un turno de prueba, corregirlo,
   cancelarlo, hacer una consulta simple y una con métricas, confirmar que
   se ve bien en el panel, y borrarlo.
   > Ejemplo: "Turno de prueba, lavado premium, mañana 10hs" → corregirlo
   > → cancelarlo → preguntar "¿qué turnos hay hoy?".
9. **Avisarle al cliente** que ya puede usar el grupo de WhatsApp y el
   panel.
   > Ejemplo: avisarle a Beatriz que BB Detail ya está operativo.

## Interno (solo Núcleo)

Antes de copiar y pegar los comandos de abajo, esto es lo que hay que
reemplazar en cada uno (siguiendo el mismo ejemplo, BB Detail):

- **`<client_id>`**: el UUID del cliente (el que quedó del paso 1 de "Con
  el cliente"). Para BB Detail: `7f3c1a90-44d2-4b61-9e02-7a9b6ec0d821`.
  Si no lo tenés a mano, buscalo en Supabase:
  `select id from clients where nombre = '<nombre del cliente>';`
- **`<slug>`**: NO es el `client_id` ni el nombre del negocio — es un
  código corto que vos elegís para este cliente, solo minúsculas, números
  y guiones, sin espacios ni tildes. Para BB Detail: **`bb-detail`** (no
  "BB Detail" ni "BBDetail"). Tiene que ser siempre el mismo en todos los
  pasos de acá abajo: es el nombre de la carpeta `clientes/<slug>/` dentro
  de `rdetail-bot` y también separa a este cliente de los demás dentro del
  mismo n8n.
- **`LA-KEY-DE-NUCLEO`**: no lleva `<` `>` — ahí va pegada, tal cual, la
  API key real de Anthropic de la cuenta de Núcleo (es la misma para
  todos los clientes, no cambia con el ejemplo).

Cada paso de acá abajo tiene tres partes: la plantilla **vacía**, **qué
dato** hay que conseguir y de dónde sale, y el **ejemplo completo** ya con
los datos de BB Detail puestos.

1. **Generar el `bot_api_key`** del cliente, por SQL en Supabase.

   **Vacío:**
   ```sql
   update clients
   set bot_api_key = encode(gen_random_bytes(24), 'hex')
   where id = '<client_id>'
   returning bot_api_key;
   ```
   **Qué dato va ahí:** el `client_id` del cliente (el que generaste en
   "Con el cliente", paso 1). El `returning` de al final es necesario para
   que Supabase te muestre el valor generado — sin eso no lo ves.

   **Ejemplo completo (BB Detail):**
   ```sql
   update clients
   set bot_api_key = encode(gen_random_bytes(24), 'hex')
   where id = '7f3c1a90-44d2-4b61-9e02-7a9b6ec0d821'
   returning bot_api_key;
   ```
   Esto devuelve algo como
   `a3f1c9e2b7d4f6a8c0e1b3d5f7a9c2e4b6d8f0a2c4e6b8d1` — guardalo, es el
   `nucleo.apiKey` del paso 4.

2. **Crear el perfil de usuario de Anthropic** del cliente.

   **Vacío:**
   ```bash
   curl https://api.anthropic.com/v1/user_profiles \
     -H "x-api-key: LA-KEY-DE-NUCLEO" \
     -H "anthropic-version: 2023-06-01" \
     -H "content-type: application/json" \
     -d '{"access_type":"application","external_user_details":{"reference_id":"<slug>"}}'
   ```
   **Qué dato va ahí:** `LA-KEY-DE-NUCLEO` es la API key real de Anthropic
   de Núcleo (siempre la misma). `<slug>` es el código corto que elegiste
   para este cliente.

   **Ejemplo completo (BB Detail):**
   ```bash
   curl https://api.anthropic.com/v1/user_profiles \
     -H "x-api-key: LA-KEY-DE-NUCLEO" \
     -H "anthropic-version: 2023-06-01" \
     -H "content-type: application/json" \
     -d '{"access_type":"application","external_user_details":{"reference_id":"bb-detail"}}'
   ```
   Esto devuelve un `id` como `uprof_01BBDetailXYZ987654321` — guardalo,
   es el `anthropicUserProfileId` del paso 4.

3. **Crear la instancia de Evolution** (en `rdetail-bot`).

   **Vacío:**
   ```bash
   CLIENTE=<slug> ./infra/crear-instancia.sh
   ```
   **Qué dato va ahí:** el `<slug>` de este cliente.

   **Ejemplo completo (BB Detail):**
   ```bash
   CLIENTE=bb-detail ./infra/crear-instancia.sh
   ```
   Después de esto, el cliente escanea el QR (ver Con el cliente, paso 7).

4. **Completar la config**: copiar `config.ejemplo.json` a
   `clientes/<slug>/config.json` y llenarla a mano. Esto tiene que pasar
   **antes** de vincular el grupo (paso 5) — el script del paso 5 no
   arranca si este archivo todavía no existe.

   **Vacío** (`config.ejemplo.json`, tal como está en el repo):
   ```json
   {
     "instancia": "rdetail",
     "grupoJid": "",
     "duenoJid": "",
     "personas": {
       "5491100000000": "Nombre del dueño"
     },
     "alias": {},
     "zona": "America/Argentina/Buenos_Aires",
     "anthropicApiKey": "",
     "anthropicUserProfileId": "PONER-EL-uprof_-DE-ESTE-CLIENTE",
     "nucleo": {
       "baseUrl": "PONER-EL-DOMINIO-DE-nucleo-os-detailing",
       "apiKey": "PONER-EL-bot_api_key-DE-ESTE-CLIENTE",
       "clientId": "PONER-EL-client_id-DE-ESTE-CLIENTE"
     }
   }
   ```
   **Qué dato va en cada campo:**
   - `instancia`: el `<slug>` de este cliente.
   - `duenoJid` y las claves de `personas`: el número de WhatsApp, solo
     dígitos, sin "+" y sin espacios (`5491122334455` = 54 + 9 + código de
     área + número). `personas` lleva uno por cada persona que le va a
     escribir al bot en el grupo, incluyendo al dueño.
   - `anthropicApiKey`: se deja vacío (""); así usa la key global del
     servidor. Solo se completa si ese cliente necesita una key distinta.
   - `anthropicUserProfileId`: el `uprof_...` que devolvió el paso 2.
   - `nucleo.baseUrl`: el dominio de `nucleo-os-detailing` en producción
     (es siempre el mismo, no cambia por cliente).
   - `nucleo.apiKey`: el `bot_api_key` que generaste en el paso 1.
   - `nucleo.clientId`: el `client_id` ("Con el cliente", paso 1).
   - `grupoJid`: se deja vacío acá — lo completa solo el paso 5
     (`buscar-grupo.sh`), no hace falta tocarlo a mano.

   **Ejemplo completo (BB Detail):**
   ```json
   {
     "instancia": "bb-detail",
     "grupoJid": "",
     "duenoJid": "5491122334455",
     "personas": {
       "5491122334455": "Beatriz (dueña)",
       "5491199887766": "Brian (encargado)"
     },
     "alias": {},
     "zona": "America/Argentina/Buenos_Aires",
     "anthropicApiKey": "",
     "anthropicUserProfileId": "uprof_01BBDetailXYZ987654321",
     "nucleo": {
       "baseUrl": "https://nucleo-os-detailing-zeta.vercel.app",
       "apiKey": "a3f1c9e2b7d4f6a8c0e1b3d5f7a9c2e4b6d8f0a2c4e6b8d1",
       "clientId": "7f3c1a90-44d2-4b61-9e02-7a9b6ec0d821"
     }
   }
   ```

5. **Vincular el grupo**. Hace falta que el archivo del paso 4 ya exista y
   que el bot ya esté agregado al grupo (Con el cliente, paso 7).

   **Vacío:**
   ```bash
   CLIENTE=<slug> NOMBRE="Nombre exacto del grupo" ./infra/buscar-grupo.sh
   ```
   **Qué dato va ahí:** el `<slug>` de este cliente, y el nombre del grupo
   de WhatsApp tal cual aparece escrito en WhatsApp (mayúsculas, espacios
   y todo).

   **Ejemplo completo (BB Detail):**
   ```bash
   CLIENTE=bb-detail NOMBRE="BB Detail - Turnos" ./infra/buscar-grupo.sh
   ```

6. **Deploy**.

   **Vacío:**
   ```bash
   CLIENTE=<slug> ./infra/deploy.sh
   ```
   **Qué dato va ahí:** el `<slug>` de este cliente.

   **Ejemplo completo (BB Detail):**
   ```bash
   CLIENTE=bb-detail ./infra/deploy.sh
   ```
   Avisar antes de correrlo si hay otros clientes con el bot activo (este
   paso reinicia n8n para todos).
