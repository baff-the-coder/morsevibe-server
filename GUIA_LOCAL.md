# MorseVibe Server: guia local

MorseVibe Server es una aplicacion Node.js que ofrece una interfaz web local y comunica el navegador con un receptor Android mediante WebSocket. El servidor escucha en `0.0.0.0`, por lo que tambien puede ser alcanzado desde otros equipos de la misma red local.

## Requisitos

- Node.js 18 o posterior.
- npm.
- Android y PC conectados a la misma red Wi-Fi o Ethernet.
- Puerto `8765` disponible.

Las dependencias se instalan con `npm ci`.

## Inicio rapido en Linux

Desde una terminal:

```bash
cd /ruta/a/morsevibe-server
npm ci
npm start
```

Si solo deseas restaurar las dependencias de ejecucion:

```bash
npm install --omit=dev
npm start
```

Direcciones disponibles:

- Panel principal: http://localhost:8765
- Tablero de ajedrez: http://localhost:8765/chess.html
- Desde Android u otro equipo de la red: `http://<IP-del-PC>:8765`

Para usar el puerto TCP `8765`, busca la IP local en el inicio del servidor o con:

```bash
hostname -I
```

Si el servidor no abre el navegador automaticamente, abre una de las URLs anteriores manualmente.

Detener el servidor:

```text
Ctrl+C
```

Ejecutar las pruebas:

```bash
npm test
```

## Inicio en Windows

### Metodo recomendado: Node.js

1. Instala Node.js 18 o posterior.
2. Abre PowerShell o la terminal de VS Code.
3. Entra al directorio del proyecto:

```powershell
cd C:\ruta\a\morsevibe-server
npm ci
npm start
```

Tambien puedes usar el archivo incluido:

```text
start.bat
```

El archivo `start.bat` instala las dependencias si falta `node_modules` y ejecuta `node server.js`.

Las URLs son las mismas:

- Panel principal: http://localhost:8765
- Tablero de ajedrez: http://localhost:8765/chess.html

Deten el servidor con `Ctrl+C`, o cierra la ventana donde se esta ejecutando.

### Metodo portable: archivo .exe

En un equipo con Node.js 22:

```powershell
npm ci
npm run build:exe
```

O ejecuta:

```text
build-exe.bat
```

El ejecutable generado queda en `dist\MorseVibe.exe`.

El equipo que solo va a usar el ejecutable no necesita tener Node.js instalado. Al iniciarlo, la configuracion se crea junto al `.exe`.

## Configuracion

La primera ejecucion crea `config.json` junto al codigo. En Linux, las opciones importantes son:

```json
{
  "port": 8765,
  "pairing_code": null,
  "morse_mode": "binary",
  "unit_ms": 150,
  "queue_policy": "queue",
  "group_pulses": false,
  "max_queue": 5,
  "open_browser": true
}
```

Si `pairing_code` no contiene entre 4 y 12 digitos, el servidor genera uno nuevo. Las reglas y tiempos Morse disponibles se describen en `server.js`, `morse.js` y `session.js`.

Para cambiar el puerto sin editar el archivo:

Linux:

```bash
PORT=9000 npm start
```

Windows PowerShell:

```powershell
$env:PORT=9000
npm start
```

Usa el mismo puerto en el receptor Android.

## Vincular Android

1. Inicia el servidor en el PC.
2. Anota la IP mostrada al iniciar y el codigo de vinculacion.
3. En el receptor Android, configura esa IP, el puerto `8765` y el codigo de vinculacion.
4. Mantén el PC y el Android en la misma red local.
5. Abre el panel de ajedrez en `http://localhost:8765/chess.html` desde el PC.

Solo una interfaz local puede actuar como transmisor. El servidor acepta los paneles WebSocket solo desde el propio PC y rechaza transmisores desde otros equipos u orígenes no autorizados.

## Puertas y firewall

### Linux

Si Android no puede conectar, permite el puerto temporalmente segun tu firewall. Con `ufw`:

```bash
sudo ufw allow 8765/tcp
sudo ufw status
```

Para quitar la regla:

```bash
sudo ufw delete allow 8765/tcp
```

### Windows

Si Windows Defender bloquea la conexion, crea una regla de entrada para TCP `8765`:

1. Abre **Firewall de Windows Defender con seguridad avanzada**.
2. Selecciona **Reglas de entrada** y luego **Nueva regla**.
3. Elige **Puerto**, protocolo **TCP** y puerto **8765**.
4. Permite la conexion y aplica la regla a las redes privadas.

Tambien puedes comprobar si el puerto responde:

```powershell
Test-NetConnection localhost -Port 8765
```

## Comportamiento del programa

- La interfaz HTTP solo sirve `index.html`, `chess.html` y `chess.js`.
- El panel principal permite la pulsacion manual y el control basico.
- El panel de ajedrez valida movimientos, genera secuencias Morse y administra la cola.
- El receptor Android recibe eventos `PRESS` y `RELEASE`, no patrones Morse completos.
- El servidor se limita a un receptor Android conectado.
- Las pulsaciones tienen limites de seguridad y se cancelan al perder al transmisor o superar el tiempo maximo.
- Los movimientos del rival se muestran en el tablero, pero no generan vibraciones hacia Android.

## Solucion de problemas

**Puerto ocupado**

```text
El puerto 8765 ya está en uso.
```

Cambia `port` en `config.json` o detén el proceso que usa ese puerto.

**Android no conecta**

- Confirma que ambas maquinas están en la misma red.
- Comprueba el codigo de vinculacion.
- Comprueba IP y puerto.
- Abre el puerto en el firewall.
- Evita redes Wi-Fi con aislamiento de clientes.

**La pagina no carga**

Comprueba desde el mismo PC:

```bash
curl http://127.0.0.1:8765/
```

Debe devolver una respuesta HTTP `200`.
