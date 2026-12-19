# Política de seguridad

## Reportar una vulnerabilidad

Si descubres una vulnerabilidad de seguridad en Modora, repórtala contactando directamente a quien mantiene el proyecto.

Incluye:
- Una descripción de la vulnerabilidad
- Pasos para reproducirla
- Impacto potencial
- Cualquier corrección sugerida (si corresponde)

## Consideraciones de seguridad

### Almacenamiento de claves de API

Modora guarda localmente en tu dispositivo las claves de API de los proveedores de LLM y TTS. Esto significa que:

- Las claves se guardan solo localmente en tu dispositivo
- Las claves no se envían a ningún servidor salvo a los proveedores de API correspondientes
- Las claves persisten hasta que las eliminas en Configuración o borras los datos de la app

**Recomendaciones:**
- Usa Modora solo en dispositivos de confianza
- Cuando sea posible, considera usar claves de API con límites de uso
- Elimina las claves de API en Configuración si usas un dispositivo compartido

### Aplicación del lado del cliente

Modora guarda todos tus datos localmente en tu dispositivo. Al autoalojar, las peticiones de chat, de obtención de modelos y de voz de Fish Audio pasan por rutas de API del servidor de SvelteKit antes de llegar al proveedor. Con `ALLOW_LOCAL_PROVIDER_HOSTS=true` definido, las peticiones de voz a un servidor TTS local (TTS local u OmniVoice) que el cliente no puede alcanzar directamente se reenvían de la misma forma, siempre solo a `/v1/audio/speech` bajo la URL base configurada. Antes de reenviar a una URL base proporcionada por el cliente, el servidor resuelve su host y rechaza direcciones de loopback, privadas, link-local y de metadatos de la nube, y nunca sigue redirecciones. `ALLOW_LOCAL_PROVIDER_HOSTS=true` abre los rangos de loopback y privados para quienes autoalojan; las direcciones link-local y de metadatos siguen bloqueadas. No se guarda ningún dato en el servidor. El servidor actúa solo como intermediario de paso. Cuando se usa la versión alojada en modora.dev, estas peticiones pasan por el servidor del despliegue de la misma manera, con un límite de 240 peticiones de API por minuto por dirección IP.

### Herramientas MCP

MCP está desactivado salvo que un despliegue autoalojado defina `MCP_ENABLED=server`, y las rutas `/api/mcp/*` no tienen autenticación, así que coloca un proxy inverso con autenticación delante de cualquier despliegue compartido. Los servidores stdio fallan de forma cerrada: cada entrada de `MCP_STDIO_ALLOWED_COMMANDS` es una línea de comandos completa con la que una petición debe coincidir exactamente (un `*` final permite argumentos adicionales), las variables de entorno del cliente se descartan salvo que estén nombradas en `MCP_STDIO_ENV_ALLOWLIST`, y las variables que cambian cómo se carga el código (`PATH`, `NODE_OPTIONS`, `LD_PRELOAD`, `BASH_ENV`, `PYTHONPATH`, `NPM_CONFIG_*` y similares) nunca se reenvían. Por defecto, la app pregunta antes de cada llamada a una herramienta e indica al modelo que los resultados de las herramientas son datos no confiables.

### Acceso a archivos en escritorio

La app de escritorio no tiene acceso permanente de lectura a tus archivos. Solo lee los archivos que arrastras a la ventana (el plugin de sistema de archivos añade a su alcance las rutas soltadas) y solo escribe en tu carpeta de Descargas.

En Linux, WebKitGTK no tiene un aviso propio para el micrófono, así que la app de escritorio concede acceso al micrófono a sus propias ventanas sin preguntar. La grabación solo empieza cuando pulsas el botón del micrófono o el atajo de pulsar para hablar. La cámara y los demás permisos mantienen los valores por defecto del webview. En macOS y Windows sigue aplicándose el aviso del sistema.

### Peticiones de red en escritorio

La app de escritorio envía las peticiones a los proveedores (chat, listas de modelos, voz, transcripción) mediante el plugin HTTP de Tauri, que se ejecuta en el núcleo nativo de la app, así que la política CORS de un proveedor no se aplica. Estas peticiones no llevan cabecera `Origin`, como cualquier cliente nativo. Omitirla requiere la función `unsafe-headers` del plugin, que también permite que los propios scripts de la app definan otras cabeceras normalmente prohibidas en estas peticiones; la Content-Security-Policy de escritorio bloquea los scripts en línea y remotos, que es lo que mantiene esa capacidad fuera de alcance. El alcance del plugin permite cualquier URL `http`/`https` porque los proveedores y los servidores MCP se configuran en tiempo de ejecución.

### Cabeceras de seguridad web

Las respuestas del servidor incluyen `Content-Security-Policy: frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin` y una `Permissions-Policy` que permite el micrófono y WebXR solo en el propio origen de la app.

### Servicios de terceros

Cuando configuras claves de API, Modora se comunica directamente con:
- Proveedores de LLM (OpenAI, Anthropic, Google, etc.)
- Proveedores de TTS (ElevenLabs, OpenAI, etc.)

Revisa las políticas de privacidad y los términos de servicio de los proveedores que decidas usar.

## Versiones compatibles

| Versión | Compatible         |
| ------- | ------------------ |
| 0.x.x   | :white_check_mark: |

## Actualizaciones

Las actualizaciones de seguridad se publicarán según sea necesario. Sigue el repositorio para recibir notificaciones sobre actualizaciones importantes.
