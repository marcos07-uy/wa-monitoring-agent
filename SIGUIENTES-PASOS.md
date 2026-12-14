# Siguientes pasos para poner WA Agent en funcionamiento

Primero probá el panel en tu servidor mediante un túnel SSH. Después conectá CloudFront para abrirlo en `https://marcos-lucas.uy/waagent`.

El panel permite leer informes generados y subir archivos Markdown. La captura automática de WhatsApp sigue bloqueada. Por ahora podés trabajar con la demo o cargar informes manualmente.

## 1. Publicá los cambios del sitio personal

En tu checkout local de `marcos_personal`, revisá y publicá por tu flujo habitual estos dos archivos:

- `infra/terraform/aws/main.tf`
- `infra/terraform/aws/waagent.tf`

Esos cambios agregan las rutas privadas a CloudFront. El workflow de Hugo publica el sitio estático. La configuración de CloudFront se aplica por separado con Terraform, en el paso 4.

## 2. Cloná y compilá en el servidor

Desde una cuenta sin privilegios, con Git y `nvm` instalados:

```sh
git clone https://github.com/marcos07-uy/wa-monitoring-agent.git
git clone https://github.com/marcos07-uy/marcos_personal.git

cd wa-monitoring-agent
nvm install
nvm use
node --version
npm ci
npm run build
```

`.nvmrc` fija la versión de Node. Si algún repositorio es privado, usá una cuenta de GitHub con acceso o una clave de despliegue de solo lectura.

## 3. Probá con datos de la demo

Desde `wa-monitoring-agent`, generá un informe de prueba y las credenciales:

```sh
npm start -- demo
npm start -- panel-clave
```

Guardá en tu gestor la contraseña que imprime `panel-clave`. Creá un archivo `.env` privado en la raíz del repo:

```sh
umask 077
touch .env
chmod 600 .env
```

Editá `.env` y agregá estas líneas, junto con la línea completa `PANEL_PASSWORD_HASH=…` de `panel-clave`:

```dotenv
PANEL_USER=marcos
PANEL_DEMO=true
```

Iniciá el panel en el servidor:

```sh
npm start -- panel
```

Desde **tu computadora**, abrí un túnel SSH y dejalo corriendo:

```sh
ssh -N -L 3080:127.0.0.1:3080 TU_USUARIO@TU_SERVIDOR
```

Entrá a [http://127.0.0.1:3080/waagent](http://127.0.0.1:3080/waagent) con el usuario y la contraseña. Abrí el informe de la demo y probá subir un Markdown sintético. En esta etapa los archivos quedan en `data/demo/reports/`.

## 4. Publicá el panel en marcos-lucas.uy/waagent

1. Creá un DNS de origen, por ejemplo `waagent-origin.marcos-lucas.uy`, que apunte al servidor y tenga un certificado TLS válido. El origen debe ser accesible por HTTPS desde CloudFront.
2. Configurá el bloque HTTPS de Nginx con las dos ubicaciones para `/waagent` que figuran en la [guía de despliegue](docs/panel-deployment.md). Nginx reenvía al panel en `127.0.0.1:3080`. Dejá ese puerto accesible solo desde el propio servidor.
3. En `.env` conservá `PANEL_USER` y `PANEL_PASSWORD_HASH`, quitá `PANEL_DEMO` y agregá `PANEL_ORIGIN=https://marcos-lucas.uy`. Generá un secreto nuevo con `openssl rand -hex 32` y guardalo como `PANEL_PROXY_TOKEN`. Reiniciá el panel. El modo normal usa `data/reports/`.
4. En el Terraform de `marcos_personal/infra/terraform/aws/`, configurá `waagent_origin_hostname` con el DNS del paso 1 y `waagent_origin_token` con el mismo valor que `PANEL_PROXY_TOKEN`. Usá el **estado existente** de Terraform que ya administra la distribución de `marcos-lucas.uy`. Pasá el secreto como variable sensible y protegé ese estado.
5. Revisá el plan de Terraform. Verificá que actualice la distribución existente, agregue el origen y enrute `/waagent` y `/waagent/*` con caché desactivada. Aplicá el plan revisado.
6. Abrí [marcos-lucas.uy/waagent](https://marcos-lucas.uy/waagent) en una ventana privada. Debe aparecer el inicio de sesión. Probá subir, abrir y descargar un Markdown. Cerrá sesión y verificá que la URL de descarga deje de servir el archivo. Comprobá también que el DNS de origen directo no muestre el panel sin pasar por CloudFront.

Si todavía no hay informes automáticos, podés subir un Markdown desde el propio panel. Los informes generados por el agente y las cargas manuales aparecen en el mismo índice.

## 5. Dejá el panel y el trabajador activos

Ejecutá `npm start -- panel` y `npm start -- run` como servicios separados. En Linux con systemd, podés crear `/etc/systemd/system/waagent@.service` con esta plantilla. Reemplazá las rutas, el usuario y el grupo por los de tu servidor. Dentro del repo, `node -p process.execPath` muestra la ruta del Node seleccionado por `nvm`.

```ini
[Unit]
Description=WA Agent (%i)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=waagent
Group=waagent
WorkingDirectory=/ruta/wa-monitoring-agent
ExecStart=/ruta/absoluta/node /ruta/wa-monitoring-agent/dist/src/cli.js %i
Restart=on-failure
UMask=0077

[Install]
WantedBy=multi-user.target
```

Detené cualquier instancia iniciada a mano antes de activar los servicios. Asegurate de que el usuario configurado pueda leer el repo, ejecutar Node y escribir en `data/`.

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now waagent@panel waagent@run
sudo systemctl status waagent@panel waagent@run
```

El panel sirve la página. El trabajador analiza la cola de mensajes, actualiza informes y entrega los avisos configurados. Para ver los registros:

```sh
sudo journalctl -u waagent@panel -u waagent@run -f
```

## 6. Conectá un destino de avisos

Cuando tengas un receptor HTTPS privado, agregá sus datos a `.env`:

```dotenv
ALERT_WEBHOOK_URL=https://tu-receptor.example/avisos
ALERT_WEBHOOK_TOKEN=token-del-receptor
```

Reemplazá los valores de ejemplo. El token tiene que usar entre 32 y 128 caracteres alfanuméricos, guiones o guiones bajos. Reiniciá `waagent@run`. El receptor puede convertir el aviso en un correo u otro canal. Recibe un enlace al informe protegido y un identificador para deduplicar reintentos. La demo y las cargas manuales no envían avisos. [Contrato del webhook y detalles de despliegue](docs/panel-deployment.md)
