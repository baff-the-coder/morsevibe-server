# Guía para crear el APK receptor Android (MorseVibe Receiver)

Este documento describe cómo construir desde cero la app Android receptora que se conecta por WebSocket a `morsevibe-server` (tanto en red local `ws://` como desplegado en Northflank `wss://`) y ejecuta las vibraciones de forma fiable incluso con la pantalla apagada.

---

## 1. Contrato real con el servidor

Basado en `server.js`, `protocol.js`, `morse.js` y `config.js`:

- **Endpoint WebSocket**:
  - Red local: `ws://<IP-del-PC>:8765/ws` (requiere `usesCleartextTraffic="true"` en Android 9+ si usas `ws://` sin TLS).
  - Northflank / Internet: `wss://<tu-servicio>.northflank.app/ws` (TLS automático en puerto 443).
- **Límites del protocolo para el receptor**:
  - `authTimer`: **5000 ms** desde que abre el socket para enviar `CONNECT` (`server.js:359-361`), si no el servidor cierra con `4000 auth_timeout`.
  - `MAX_PEER_BYTES`: **1024 bytes** por mensaje entrante del receptor (`server.js:76, 365`), si lo supera cierra con `1009 too_big`.
  - `device_id`: opcional, debe cumplir `/^[A-Za-z0-9_-]{1,32}$/` (`protocol.js:15`). Si se omite, el servidor asigna `'android_01'`.
  - `pairing_code`: 4 a 12 dígitos (`config.js:38`). `AttemptLimiter` bloquea tras **5 fallos en 60 s** por IP (`4029 too_many_attempts`).
  - **Slot único**: si conectas un segundo móvil o reconectas mientras el socket anterior sigue abierto, el servidor cierra el anterior con `4002 replaced` (`server.js:484-492`).
  - **Timeouts y Heartbeat**:
    - El servidor envía `{"type":"HEARTBEAT","device_id":"server","timestamp":...}` cada **1000 ms** (`server.js:524`).
    - El servidor desconecta al receptor si pasa más de `receiver_timeout_ms` (**5000 ms** por defecto) sin recibir ningún mensaje suyo (`server.js:519-522`).
    - **Regla en Android**: responder cada `HEARTBEAT` recibido (o enviar uno propio cada 1000–2000 ms). Si el móvil pasa >3–4 s sin recibir `HEARTBEAT` del servidor, dar el socket por caído y reconectar.

### Mensajes exactos

1. **Android → Servidor (Handshake obligatorio)**:
   ```json
   {
     "type": "CONNECT",
     "role": "receiver",
     "device_id": "android_01",
     "code": "571237",
     "caps": ["pattern"]
   }
   ```
   *(El servidor actual ignora `caps` tras sanearlo y envía `PRESS`/`RELEASE`; si implementas el modo `PATTERN` descrito en `ADAPTACION_NORTHFLANK.md`, `caps: ["pattern"]` activará el envío de secuencias completas sin jitter).*

2. **Servidor → Android (Respuesta de conexión)**:
   - Éxito: `{"type":"CONNECT","ok":true,"role":"receiver","device_id":"android_01"}`
   - Error de código: `{"type":"CONNECT","ok":false,"error":"bad_code"}` seguido de cierre `4001`.
   - Bloqueado por intentos: `{"type":"CONNECT","ok":false,"error":"too_many_attempts"}` seguido de cierre `4029`.

3. **Servidor → Android (Vibración en modo actual: eventos discretos)**:
   - Iniciar vibración:
     ```json
     {"type":"PRESS","device_id":"android_01","timestamp":1730000000000,"seq":1}
     ```
   - Detener vibración:
     ```json
     {"type":"RELEASE","device_id":"android_01","timestamp":1730000000150,"seq":2}
     ```
   - **Nota sobre `seq`**: procesar en orden; si llega un `PRESS` cuando ya está vibrando, ignorar o reiniciar el temporizador de seguridad; al recibir `RELEASE`, llamar siempre a `vibrator.cancel()`.

4. **Servidor → Android (Modo recomendado para Internet/Northflank: `PATTERN` + `CANCEL`)**:
   - `morse.js` genera `timings[]` con el formato nativo de `VibrationEffect.createWaveform(timings, -1)`:
     - Índice `0`: pausa inicial (`0` ms).
     - Índices impares (`1, 3, 5...`): duración de vibración en ms.
     - Índices pares (`2, 4, 6...`): duración de pausa en ms (ningún valor supera `2000 ms`; pausas largas ya vienen partidas con vibraciones intermedias de `0 ms` según `morse.js:152-168`).
   - Mensaje `PATTERN`:
     ```json
     {"type":"PATTERN","timings":[0,150,150,450,...],"total_ms":4650,"seq":3}
     ```
   - Mensaje `CANCEL`:
     ```json
     {"type":"CANCEL","seq":4}
     ```
     → Llamar inmediatamente a `vibrator.cancel()`.

5. **Keepalive bidireccional**:
   - Enviar: `{"type":"HEARTBEAT","device_id":"android_01"}`
   - Al desconectar voluntariamente: `{"type":"DISCONNECT","device_id":"android_01"}` y cerrar con código `1000`.

---

## 2. Permisos y requisitos críticos de Android

Para que el teléfono vibre dentro del bolsillo con la pantalla apagada (sin que Doze Mode mate la app o corte el WebSocket):

1. **`ForegroundService` con notificación persistente**:
   - Un WebSocket en una `Activity` se congela segundos después de apagar la pantalla. Debe vivir dentro de un `Service` ejecutado con `startForegroundService(...)`.
2. **`PowerManager.PARTIAL_WAKE_LOCK`**:
   - Mantener un `PartialWakeLock` mientras el servicio esté conectado (o al menos al recibir eventos y durante las vibraciones) para que la CPU procese los paquetes WebSocket con pantalla apagada.
3. **Atributos de vibración (`VibrationAttributes` / `AudioAttributes`)**:
   - En Android 13+ (API 33+), muchas ROMs silencian vibraciones en segundo plano si no tienen uso adecuado. Usa `VibrationAttributes.Builder().setUsage(VibrationAttributes.USAGE_ALARM).build()` (o `USAGE_ACCESSIBILITY` / `USAGE_MEDIA`) al llamar a `vibrator.vibrate(effect, attrs)`.
4. **Exención de optimización de batería**:
   - Solicitar al usuario desactivar la optimización de batería para la app (`Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` o manualmente en Ajustes → Batería → Sin restricciones).

### `AndroidManifest.xml` mínimo
```xml
<manifest xmlns:android="http://schemas.android.com/apk/res/android">

    <uses-permission android:name="android.permission.INTERNET" />
    <uses-permission android:name="android.permission.VIBRATE" />
    <uses-permission android:name="android.permission.WAKE_LOCK" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
    <!-- Obligatorio en targetSdk 34+ (Android 14+) -->
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_DATA_SYNC" />
    <!-- Obligatorio en Android 13+ para mostrar la notificación del servicio -->
    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />

    <!-- Solo si necesitas ws:// sin TLS en red local (para wss:// en Northflank puedes omitir usesCleartextTraffic) -->
    <application
        android:usesCleartextTraffic="true"
        ...>

        <service
            android:name=".MorseReceiverService"
            android:exported="false"
            android:foregroundServiceType="dataSync" />
    </application>
</manifest>
```

---

## 3. Dependencias Gradle (`app/build.gradle.kts`)

Solo necesitas **OkHttp** (incluye soporte nativo de WebSocket `wss://` sobre TLS 1.3 y reconexión limpia):

```kotlin
dependencies {
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
}
```
*(Puedes usar `org.json.JSONObject` y `org.json.JSONArray` integrados en el SDK de Android para no añadir librerías extra de JSON).*

---

## 4. Implementación clave en Kotlin

### A. Controlador de vibración (`HapticPlayer.kt`)

```kotlin
import android.content.Context
import android.os.Build
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager

class HapticPlayer(context: Context) {
    private val vibrator: Vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        val vm = context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager
        vm.defaultVibrator
    } else {
        @Suppress("DEPRECATION")
        context.getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
    }

    /** Inicia vibración continua hasta que llegue RELEASE (tope de seguridad: 30000 ms). */
    fun press(maxMs: Long = 30_000L) {
        val effect = VibrationEffect.createOneShot(maxMs, VibrationEffect.DEFAULT_AMPLITUDE)
        vibrateCompat(effect)
    }

    /** Detiene cualquier vibración en curso. */
    fun releaseOrCancel() {
        vibrator.cancel()
    }

    /** Reproduce un patrón timings[] tal como lo entrega morse.js (para modo PATTERN). */
    fun playWaveform(timings: LongArray) {
        if (timings.isEmpty()) return
        val effect = VibrationEffect.createWaveform(timings, -1)
        vibrateCompat(effect)
    }

    private fun vibrateCompat(effect: VibrationEffect) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val attrs = VibrationAttributes.Builder()
                .setUsage(VibrationAttributes.USAGE_ALARM)
                .build()
            vibrator.vibrate(effect, attrs)
        } else {
            @Suppress("DEPRECATION")
            val audioAttrs = android.media.AudioAttributes.Builder()
                .setUsage(android.media.AudioAttributes.USAGE_ALARM)
                .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()
            @Suppress("DEPRECATION")
            vibrator.vibrate(effect, audioAttrs)
        }
    }
}
```

### B. Servicio WebSocket en segundo plano (`MorseReceiverService.kt`)

Puntos clave que debe implementar el servicio:
1. **Crear canal de notificación** (`NotificationChannel`, importancia `LOW`) y llamar a `startForeground(1, notification)` al iniciar (en Android 14+, pasando `ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC`).
2. **Cliente OkHttp configurado para WebSockets estables**:
   ```kotlin
   private val client = OkHttpClient.Builder()
       .readTimeout(0, TimeUnit.MILLISECONDS) // obligatorio para sockets de larga duración
       .pingInterval(15, TimeUnit.SECONDS)    // mantiene viva la conexión a través de proxies/NAT
       .build()
   ```
3. **Bucle de conexión y parsing de mensajes**:
   - Al abrir (`onOpen`): enviar `CONNECT` con `role = "receiver"`, `device_id`, `code` y `caps = ["pattern"]`.
   - En `onMessage(text)`:
     - `CONNECT`: si `ok == true`, arrancar timer de `HEARTBEAT` cada `1500 ms` y registrar `lastServerSeen = SystemClock.elapsedRealtime()`. Si `ok == false`, detener reconexión automática y mostrar error (`bad_code` / `too_many_attempts`).
     - `HEARTBEAT`: actualizar `lastServerSeen` y responder `{"type":"HEARTBEAT","device_id":deviceId}`.
     - `PRESS`: llamar `haptic.press()`.
     - `RELEASE`: llamar `haptic.releaseOrCancel()`.
     - `PATTERN` (si el servidor lo soporta): leer `JSONArray("timings")` a `LongArray` y llamar `haptic.playWaveform(timings)`.
     - `CANCEL`: llamar `haptic.releaseOrCancel()`.
4. **Watchdog local en Android**:
   - Cada `1000 ms`, si `elapsedRealtime() - lastServerSeen > 5000`, cerrar el socket con `cancel()` y programar reconexión con backoff (`1 s → 2 s → 4 s → 8 s`, máx `15 s`).
   - En `onFailure` o `onClosing` (salvo código `4001`, `4002` o `4029`, o cierre manual del usuario): llamar `haptic.releaseOrCancel()` (nunca dejar el motor vibrando si cae la red) y reconectar.
5. **Limpieza en `onDestroy()`**:
   - Enviar `{"type":"DISCONNECT","device_id":deviceId}`, cerrar el WebSocket con `1000`, llamar `haptic.releaseOrCancel()`, liberar el `WakeLock` y cancelar los timers.

---

## 5. Interfaz mínima recomendada en la Activity

- Campo **URL del servidor**: ej. `wss://morsevibe-xxx.northflank.app/ws` (o `ws://192.168.1.50:8765/ws` en local). Guardar en `SharedPreferences`.
- Campo **Código de vinculación**: 4–12 dígitos.
- Campo **ID de dispositivo** (opcional, por defecto `android_01`).
- Botón **Conectar / Desconectar** que inicia/detiene `MorseReceiverService`.
- Indicador de estado en vivo (Conectado / Desconectado / Error de código) mediante `StateFlow` o `LocalBroadcastManager`.
- Botón **Probar vibración local** (`haptic.playWaveform(longArrayOf(0, 150, 150, 450))`) para verificar sin red que el teléfono vibra correctamente y que las duraciones se sienten bien.

---

## 6. Cómo generar el APK

### Opción A: Android Studio (GUI)
1. **File → New → New Project → Empty Views Activity** (Kotlin, Minimum SDK: **API 26 / Android 8.0** para usar `VibrationEffect` sin fallbacks viejos; Target SDK: **34 o 35**).
2. Añadir OkHttp en `app/build.gradle.kts`, permisos en `AndroidManifest.xml`, `HapticPlayer.kt`, `MorseReceiverService.kt` y la UI en `MainActivity.kt`.
3. Para pruebas rápidas: **Build → Build Bundle(s) / APK(s) → Build APK(s)** → genera `app/build/outputs/apk/debug/app-debug.apk`.
4. Para versión final firmada: **Build → Generate Signed Bundle / APK → APK**, crear un keystore `.jks` y compilar `release`.

### Opción B: Línea de comandos (Gradle CLI)
Desde la carpeta del proyecto Android:
```bash
# APK de depuración
./gradlew assembleDebug

# Instalar directamente por USB/ADB
adb install -r app/build/outputs/apk/debug/app-debug.apk

# APK de release (requiere signingConfigs configurado en build.gradle.kts)
./gradlew assembleRelease
```

---

## 7. Pruebas recomendadas del APK antes de usarlo en serio

1. **Con pantalla apagada 5+ minutos**: bloquear el teléfono, esperar 5 minutos en Wi-Fi y luego en 4G/5G, enviar una jugada desde `chess.html` y verificar que vibra de inmediato sin haber perdido el socket.
2. **Corte de red a mitad de vibración**: pulsar el botón manual **Vibrar** y desconectar Wi-Fi/datos en el móvil → el watchdog debe llamar `vibrator.cancel()` y no quedarse vibrando infinito.
3. **Código erróneo (`4001`)**: comprobar que la app muestra "Código incorrecto" y **no** entra en bucle infinito de reconexión (evita activar el bloqueo `4029` de 60 s en el servidor).
4. **Reconexión limpia (`4002`)**: verificar que al pulsar "Reconectar" el servidor reemplaza la sesión anterior y vuelve a mostrar `Conectado` en `chess.html`.
