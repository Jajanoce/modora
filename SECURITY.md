# Política de seguridad

## Reportar una vulnerabilidad

Si descubres una vulnerabilidad de seguridad en Modora, repórtala contactando directamente a quien mantiene el proyecto.

Incluye:
- Una descripción de la vulnerabilidad
- Pasos para reproducirla
- Impacto potencial
- Cualquier corrección sugerida (si corresponde)

## Consideraciones de seguridad

Modora es una app de escritorio para Linux. Todos tus datos se guardan localmente en tu equipo y no hay ningún servidor de Modora que los reciba o los procese.

### Almacenamiento de claves de API

Modora guarda localmente en tu dispositivo las claves de API de los proveedores de LLM y TTS. Esto significa que:

- Las claves se guardan solo localmente en tu dispositivo
- Las claves no se envían a ningún servidor salvo a los proveedores de API correspondientes
- Las claves persisten hasta que las eliminas en Configuración o borras los datos de la app

**Recomendaciones:**
- Usa Modora solo en dispositivos de confianza
- Cuando sea posible, considera usar claves de API con límites de uso
- Elimina las claves de API en Configuración si usas un dispositivo compartido

### Acceso a archivos en escritorio

La app de escritorio no tiene acceso permanente de lectura a tus archivos. Solo lee los archivos que arrastras a la ventana (el plugin de sistema de archivos añade a su alcance las rutas soltadas) y solo escribe en tu carpeta de Descargas.

En Linux, WebKitGTK no tiene un aviso propio para el micrófono, así que la app de escritorio concede acceso al micrófono a sus propias ventanas sin preguntar. La grabación solo empieza cuando pulsas el botón del micrófono o el atajo de pulsar para hablar. La cámara y los demás permisos mantienen los valores por defecto del webview.

### Peticiones de red en escritorio

La app de escritorio envía las peticiones a los proveedores (chat, listas de modelos, voz, transcripción) mediante el plugin HTTP de Tauri, que se ejecuta en el núcleo nativo de la app, así que la política CORS de un proveedor no se aplica. Estas peticiones no llevan cabecera `Origin`, como cualquier cliente nativo. Omitirla requiere la función `unsafe-headers` del plugin, que también permite que los propios scripts de la app definan otras cabeceras normalmente prohibidas en estas peticiones; la Content-Security-Policy de escritorio bloquea los scripts en línea y remotos, que es lo que mantiene esa capacidad fuera de alcance. El alcance del plugin permite cualquier URL `http`/`https` porque los proveedores y los servidores MCP se configuran en tiempo de ejecución.

### Herramientas MCP

Los servidores MCP se configuran localmente en la app de escritorio (transportes stdio o HTTP). Por defecto, la app pregunta antes de cada llamada a una herramienta e indica al modelo que los resultados de las herramientas son datos no confiables. Conecta solo servidores MCP en los que confíes.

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

Las actualizaciones de seguridad no siguen un calendario frecuente ni recurrente; se publicarán de forma ocasional según disponibilidad y prioridad del proyecto. Puedes seguir el repositorio para enterarte cuando haya cambios relevantes.
