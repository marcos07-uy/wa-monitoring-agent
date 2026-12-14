# Panel privado en marcos-lucas.uy/waagent

El panel muestra los informes en español. Lee los informes generados por el agente en `data/reports/daily/` y permite descargar el Markdown o el JSONL disponible. El formulario también permite subir archivos Markdown UTF-8 de hasta 512 KB. Esas cargas se guardan en `data/reports/uploads/`, tienen la misma retención configurable y se muestran por separado. Subir un archivo no lo reanaliza ni crea notificaciones.

## Prueba en localhost

Con Node 26.15.0, desde la raíz del agente:

```sh
npm ci
npm run build
npm start -- demo
npm start -- panel-clave
```

El último comando imprime una contraseña aleatoria y la configuración `PANEL_PASSWORD_HASH` correspondiente. Guardá la contraseña en tu gestor y agregá solo el hash y el usuario a tu archivo `.env` privado. En Windows, configurá los permisos desde el sistema. En POSIX usá `chmod 600 .env`.

```dotenv
PANEL_USER=marcos
PANEL_DEMO=true
```

Agregá la línea `PANEL_PASSWORD_HASH` que imprimió el comando, iniciá el panel con `npm start -- panel` y abrí [http://127.0.0.1:3080/waagent](http://127.0.0.1:3080/waagent). En este modo el panel lee la carpeta de informes sintéticos. Las sesiones duran ocho horas y se cierran si reiniciás el servicio.

## Servidor de producción

1. Cloná el agente en tu servidor y ejecutá `npm ci` y `npm run build`. Usá una cuenta de servicio sin privilegios y un directorio de trabajo privado. Configurá `PANEL_USER`, `PANEL_PASSWORD_HASH`, `PANEL_ORIGIN=https://marcos-lucas.uy` y `PANEL_PROXY_TOKEN`. Generá el token de origen por separado, por ejemplo con `openssl rand -hex 32`. Omití `PANEL_DEMO`.
2. Ejecutá `npm start -- panel` y `npm start -- run` como servicios separados con el mismo usuario y directorio de trabajo, por ejemplo mediante systemd. El panel escucha únicamente en `127.0.0.1:3080` por defecto. El trabajador genera los informes y entrega los avisos externos configurados.
3. Configurá un nombre DNS de origen diferente a `marcos-lucas.uy` que apunte a tu servidor con un certificado TLS válido. En el bloque HTTPS de ese origen, preservá el prefijo `/waagent` y configurá el encabezado Host para coincidir con el dominio público.

```nginx
location = /waagent {
    proxy_pass http://127.0.0.1:3080;
    proxy_set_header Host marcos-lucas.uy;
    proxy_set_header X-Waagent-Origin $http_x_waagent_origin;
    proxy_cache off;
}

location ^~ /waagent/ {
    client_max_body_size 512k;
    proxy_pass http://127.0.0.1:3080;
    proxy_set_header Host marcos-lucas.uy;
    proxy_set_header X-Waagent-Origin $http_x_waagent_origin;
    proxy_cache off;
}
```

El panel espera que CloudFront agregue el encabezado `X-Waagent-Origin`. El proxy lo reenvía, y el panel rechaza solicitudes sin el token correcto antes de mostrar el inicio de sesión. Evitá registrar ese encabezado, credenciales o cuerpos HTTP. Mantené cerrado el puerto de Node hacia Internet. [Referencia de proxy de Nginx](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_pass)

## CloudFront en marcos_personal

El checkout de `marcos_personal` recibió dos cambios bajo `infra/terraform/aws/`. Cuando se configura `waagent_origin_hostname`, CloudFront envía solo las rutas exactas `/waagent` y `/waagent/*` a ese origen HTTPS. La política desactiva la caché y reenvía la cookie de sesión, el encabezado Origin y los datos necesarios para subir informes. Esas rutas no usan la reescritura de URLs de Hugo. El resto de los archivos públicos continúa en S3. [Comportamientos de caché de CloudFront](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/DownloadDistValuesCacheBehavior.html)

Configurá `waagent_origin_hostname` con el DNS del servidor y `waagent_origin_token` con el mismo secreto que `PANEL_PROXY_TOKEN`. Pasá el token como variable sensible en tu flujo privado de Terraform y protegé el estado, que contiene el encabezado de origen. Revisá el plan antes de aplicarlo. El workflow existente de Hugo valida Terraform y publica HTML. La configuración de CloudFront se aplica por el flujo de infraestructura. [Encabezados de origen de CloudFront](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/add-origin-custom-headers.html)

En producción verificá que el acceso directo al DNS de origen quede bloqueado, que una sesión cerrada no pueda descargar informes, y que CloudFront jamás devuelva contenido de una sesión a otra. El blog y el panel comparten el mismo origen web en este diseño. Los scripts con acceso a ese origen pueden hacer solicitudes al panel mientras la sesión esté activa. Revisá los scripts de terceros del sitio; un subdominio separado sería necesario para aislarlos mediante el navegador. [Gestión de sesiones de OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) · [Controles de CSRF de OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)

## Avisos de gravedad alta

Las observaciones de gravedad `high` crean un trabajo persistente en SQLite. Para entregar esos avisos, configurá `ALERT_WEBHOOK_URL` con el endpoint HTTPS de tu receptor privado y `ALERT_WEBHOOK_TOKEN` con el token que espera ese receptor (32 a 128 caracteres alfanuméricos, guiones o guiones bajos). El proceso `run` publica primero el informe actualizado y hace un POST al receptor. El receptor debe aceptar estos encabezados:

- `Authorization: Bearer <token>`
- `Content-Type: application/json`
- `Idempotency-Key` con el mismo identificador ante un reintento

Ejemplo de cuerpo con datos ficticios:

```json
{
  "id": "11111111111111111111111111111111",
  "event": "high_severity_alert",
  "severity": "high",
  "message": "Hay una alerta de gravedad alta para revisar en el panel privado.",
  "url": "https://marcos-lucas.uy/waagent/informe/2026-12-14"
}
```

El receptor puede convertir el aviso en un correo u otro canal privado. Un HTTP 2xx confirma recepción. La cola reintenta con espera creciente hasta una hora entre intentos, hasta que el aviso se entregue o el hallazgo se elimine por retención o corrección. El receptor debe deduplicar por identificador porque un fallo luego de recibir un POST puede provocar un segundo intento. Al activar el webhook también pueden salir avisos pendientes dentro de retención. Los avisos incluyen un enlace al informe protegido y omiten los nombres, las conversaciones y los fragmentos. El modo demo y las cargas manuales no envían avisos.

La captura en vivo sigue bloqueada. En este estado el panel sirve para revisar informes generados a partir de eventos locales o subir informes, y la cola fue verificada con datos sintéticos. El webhook requiere configurar el receptor elegido y probarlo en tu entorno antes de depender de él.
