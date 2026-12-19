# Registro de cambios

Todos los cambios notables de este proyecto se documentarán en este archivo.

El formato se basa en [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
y este proyecto sigue el [versionado semántico](https://semver.org/spec/v2.0.0.html).

## Modora: fork de Utsuwa

Modora es una versión modificada (fork) de [Utsuwa](https://github.com/JuiceBoxxGames/utsuwa), de Juice Boxx Games, con licencia AGPL-3.0-or-later. Modora no está afiliada a los autores originales ni cuenta con su respaldo. Las entradas debajo de esta nota documentan el proyecto original Utsuwa y conservan sus referencias y enlaces originales.

## [0.21.4] - 2026-11-07

Los proveedores locales y personalizados que rechazaban la app de escritorio ahora se conectan.

### Corregido
- **Escritorio:** el chat, las listas de modelos, las voces de ElevenLabs y la gestión de voces de OmniVoice ya no dependen de la configuración CORS de un proveedor. LM Studio con su opción CORS desactivada, Together y otros endpoints compatibles con OpenAI que rechazaban la app ahora se conectan, y una clave de API incorrecta muestra el error real del proveedor en lugar de "Failed to fetch" ([#333](https://github.com/JuiceBoxxGames/utsuwa/pull/333), cierra [#311](https://github.com/JuiceBoxxGames/utsuwa/issues/311)).
- **Escritorio en Windows:** Ollama funciona con su configuración por defecto. Ya no necesitas definir `OLLAMA_ORIGINS`; si lo añadiste solo para Utsuwa, puedes quitarlo ([#333](https://github.com/JuiceBoxxGames/utsuwa/pull/333)).

### Cambiado
- **Actualizaciones de dependencias:** parches de plugins de Tauri (HTTP, sistema de archivos, opener, atajo global), `@xsai/stream-text` 0.5, Svelte 5.57.3, mdsvex 0.12.8 y Pagefind 1.5.2 ([#329](https://github.com/JuiceBoxxGames/utsuwa/pull/329), [#295](https://github.com/JuiceBoxxGames/utsuwa/pull/295), [#293](https://github.com/JuiceBoxxGames/utsuwa/pull/293), [#296](https://github.com/JuiceBoxxGames/utsuwa/pull/296), [#294](https://github.com/JuiceBoxxGames/utsuwa/pull/294)).

## [0.21.3] - 2026-11-03

Una versión de caza de bugs: auditamos el chat, la voz, la memoria, los proveedores y la interfaz, y corregimos lo que apareció.

### Corregido
- **Voz:** el habla en streaming (OmniVoice) repetía la última oración o las dos últimas de una respuesta cuando el modelo hacía una pausa mientras la escribía ([#320](https://github.com/JuiceBoxxGames/utsuwa/pull/320), cierra [#319](https://github.com/JuiceBoxxGames/utsuwa/issues/319)).
- **Voz:** enviar un mensaje mientras ella todavía hablaba podía reproducir dos oraciones superpuestas, y la sincronización labial se detenía durante el resto de la respuesta ([#324](https://github.com/JuiceBoxxGames/utsuwa/pull/324)).
- **Voz:** un `<` o `{` suelto en una respuesta, como en "if x < 5" o ":-{", silenciaba todo lo que venía después. Los decimales, los números de versión y las direcciones web como "3.5" o "utsuwa.ai" se pronunciaban como piezas separadas ([#324](https://github.com/JuiceBoxxGames/utsuwa/pull/324)).
- **Voz:** el texto escrito justo antes de que una respuesta se cortara a mitad de oración no se pronunciaba; Detener no detenía el habla en streaming una vez que el texto había terminado; un toque rápido de pulsar para hablar podía dejar el micrófono grabando; y la entrada de voz del navegador siempre escuchaba en inglés. Ahora sigue el idioma de tu navegador ([#324](https://github.com/JuiceBoxxGames/utsuwa/pull/324)).
- **Chat:** cuando un proveedor informaba un error a mitad de una respuesta (el "overloaded" de Anthropic, fragmentos de error de OpenRouter), ella respondía "Hmm... *thinking*", y ese reemplazo se guardaba, se pronunciaba y se contaba en tus estadísticas. Los errores temporales ahora se reintentan en silencio, los demás errores devuelven tu mensaje al compositor, y una respuesta vacía muestra un error ([#326](https://github.com/JuiceBoxxGames/utsuwa/pull/326)).
- **Chat:** los modelos que razonan, en Ollama y OpenRouter dentro de la app de escritorio, se cortaban con "Reply timed out" mientras todavía estaban pensando ([#326](https://github.com/JuiceBoxxGames/utsuwa/pull/326)).
- **Chat:** las listas con viñetas y las multiplicaciones desaparecían de las respuestas, así que "6 * 7 = 42" se convertía en "6  5". Los globos de chat también perdían sus saltos de línea, así que las listas quedaban juntas en una sola línea ([#326](https://github.com/JuiceBoxxGames/utsuwa/pull/326), [#327](https://github.com/JuiceBoxxGames/utsuwa/pull/327)).
- **Chat:** un mensaje de voz o escrito enviado mientras ella todavía respondía, o mientras el chat estaba desactivado, se descartaba. Ahora vuelve al cuadro de mensaje ([#326](https://github.com/JuiceBoxxGames/utsuwa/pull/326)).
- **Chat:** pulsar Detener después de que llegaba la respuesta dejaba el texto sin procesar de la respuesta en el globo, y un aviso "¿Ejecutar herramienta?" de un turno detenido todavía podía ejecutar la herramienta más tarde. El aviso de "reintentando" ahora desaparece en cuanto llega la respuesta ([#326](https://github.com/JuiceBoxxGames/utsuwa/pull/326), [#327](https://github.com/JuiceBoxxGames/utsuwa/pull/327)).
- **Memoria:** un dato actualizado ("ahora tengo 26", "me mudé a Osaka") se trataba como duplicado del anterior y se descartaba, y un recuerdo añadido a mano en el inspector de memoria podía desaparecer. Ahora la versión más nueva reemplaza a la anterior ([#322](https://github.com/JuiceBoxxGames/utsuwa/pull/322)).
- **Memoria:** medias oraciones como "El usuario dijo: no estoy" se guardaban como recuerdos cuando el modelo no tenía nada que recordar ([#322](https://github.com/JuiceBoxxGames/utsuwa/pull/322)).
- **Eventos:** los momentos "Regreso tras una ausencia" y "Te extrañé" nunca podían ocurrir, y un momento que cerrabas sin elegir nada se volvía a abrir después de cada mensaje ([#322](https://github.com/JuiceBoxxGames/utsuwa/pull/322)).
- **Relación:** el afecto y la confianza seguían disminuyendo durante el tiempo de ausencia en el Modo compañera, donde no se pueden recuperar, así que volver al simulador de citas podía bajar tu etapa ([#322](https://github.com/JuiceBoxxGames/utsuwa/pull/322)).
- Enviar varias fotos en un mismo mensaje conservaba solo una de ellas en el tablero de fotos ([#322](https://github.com/JuiceBoxxGames/utsuwa/pull/322)).
- Combinar un respaldo con una compañera existente podía bloquear de forma permanente los momentos de historia que ocurren una sola vez ([#322](https://github.com/JuiceBoxxGames/utsuwa/pull/322)).
- Una racha de días se quedaba congelada en 1 después de una visita con el reloj del dispositivo muy adelantado ([#322](https://github.com/JuiceBoxxGames/utsuwa/pull/322)).
- **Proveedores:** los endpoints compatibles con OpenAI cuya dirección ya incluye una ruta de versión (Z.ai `.../api/paas/v4`, GitHub Models `.../inference`, Gemini `.../v1beta/openai`) recibían `/v1` añadido y fallaban. Una dirección de Ollama terminada en `/v1` no mostraba modelos ([#321](https://github.com/JuiceBoxxGames/utsuwa/pull/321)).
- **Proveedores:** la lista de modelos de OpenAI ocultaba o1, o3 y o4-mini, pero mostraba modelos de imagen, voz y transcripción que no pueden chatear. Actualizar la lista de un proveedor personalizado reemplazaba el nombre del modelo que habías escrito, y una lista de modelos de un servidor inalcanzable cargaba para siempre con un error vacío ([#321](https://github.com/JuiceBoxxGames/utsuwa/pull/321)).
- **Configuración:** el texto que estabas escribiendo en Configuración > Personaje se borraba cuando una respuesta terminaba en segundo plano ([#323](https://github.com/JuiceBoxxGames/utsuwa/pull/323)).
- **Modo foto:** los límites de la cámara nunca se activaban, así que podías orbitar por debajo del suelo ([#323](https://github.com/JuiceBoxxGames/utsuwa/pull/323)).
- Cambiar de avatar rápidamente podía guardar la miniatura de un avatar bajo otro, y el overlay de escritorio tenía una fuga de memoria cada vez que se elegía un nuevo avatar personalizado ([#323](https://github.com/JuiceBoxxGames/utsuwa/pull/323)).

### Cambiado
- **URL base compatibles con OpenAI:** Utsuwa ahora añade `/v1` solo cuando introduces únicamente el host (como `http://192.168.1.5:8000`). Una dirección que ya tiene una ruta se usa tal cual. Si introdujiste una ruta parcial que dependía del comportamiento anterior, como `https://api.groq.com/openai`, añade tú mismo el `/v1` ([#321](https://github.com/JuiceBoxxGames/utsuwa/pull/321)).
- **Actualizaciones de seguridad:** el actualizador de escritorio pasa a la 2.14.1, que resuelve un aviso crítico en su biblioteca zip, junto con correcciones de rustls, time y otras dependencias. Se resuelven 14 de los 32 avisos abiertos. El resto todavía no tiene una corrección compatible; el pull request enumera cada uno y por qué el riesgo es bajo ([#325](https://github.com/JuiceBoxxGames/utsuwa/pull/325)).

## [0.21.2] - 2026-11-01

### Corregido
- **Escritorio:** el TTS local y la entrada de voz no podían alcanzar servidores que no envían cabeceras CORS, como macos-speech-server, y mostraban "Could not reach a local TTS server" aunque el servidor funcionaba desde la terminal. La app de escritorio ahora envía estas peticiones desde su núcleo nativo, así que un servidor local no necesita configuración CORS ([#317](https://github.com/JuiceBoxxGames/utsuwa/pull/317), cierra [#316](https://github.com/JuiceBoxxGames/utsuwa/issues/316)).
- Los servidores TTS locales que solo hablan WAV rechazaban todas las peticiones. Utsuwa ahora pide WAV a los servidores locales en lugar de MP3. Kokoro-FastAPI y openedai-speech admiten ambos ([#317](https://github.com/JuiceBoxxGames/utsuwa/pull/317)).
- Un servidor TTS local sin lista de voces aparecía como inalcanzable en el menú de proveedores. Que falte la lista de voces ya no cuenta como servidor caído ([#317](https://github.com/JuiceBoxxGames/utsuwa/pull/317)).

### Cambiado
- Las herramientas MCP que devuelven imágenes ahora entregan al modelo una nota corta `[image: image/png]` en lugar de los datos de imagen sin procesar, que podían llenar su contexto. Las respuestas MCP de más de 12 MB se rechazan. Esto es la base para la búsqueda de imágenes, aportado por @dezihh ([#307](https://github.com/JuiceBoxxGames/utsuwa/pull/307)).

## [0.21.1] - 2026-10-26

### Corregido
- **Escritorio:** una clave de API de Anthropic mostraba un borde rojo y ninguna lista de modelos, aunque la misma clave funcionaba en el sitio web. La app pedía a Anthropic sus modelos sin la cabecera que Anthropic exige para las peticiones hechas directamente desde una ventana de app, así que se rechazaban. El chat ya la enviaba ([#310](https://github.com/JuiceBoxxGames/utsuwa/pull/310), cierra [#309](https://github.com/JuiceBoxxGames/utsuwa/issues/309)).

## [0.21.0] - 2026-10-25

### Añadido
- **Movimiento de la boca** en Configuración > Pantalla, para avatares personalizados cuya boca se abre demasiado o apenas se mueve cuando ella habla. Va de 0.5x a 1.5x, y el overlay de escritorio lo sigue ([#304](https://github.com/JuiceBoxxGames/utsuwa/pull/304)).

### Corregido
- **Los recordatorios de DeepSeek nunca se activaban** cuando las herramientas estaban activadas (un servidor MCP, u OmniVoice con llamadas nativas a herramientas). La petición de despertar terminaba en su última respuesta, lo que el modo de razonamiento de DeepSeek rechaza con "reasoning_content must be passed back". Los recordatorios ahora se envían como su propio turno, y no aparece nada extra en el chat ([#301](https://github.com/JuiceBoxxGames/utsuwa/pull/301), cierra [#288](https://github.com/JuiceBoxxGames/utsuwa/issues/288)).
- Los modelos que piensan mucho tiempo antes de la primera palabra, como DeepSeek V4 Pro ante una pregunta difícil, se cortaban con "Reply timed out" después de 90 segundos. El razonamiento en streaming ahora cuenta como progreso ([#301](https://github.com/JuiceBoxxGames/utsuwa/pull/301)).
- Las rondas de herramientas MCP devuelven el razonamiento del modelo, como exige la API de DeepSeek ([#301](https://github.com/JuiceBoxxGames/utsuwa/pull/301)).
- Pedir un movimiento no hacía nada con las llamadas nativas a herramientas de OmniVoice activadas. En ese modo, los modelos responden solo con llamadas a herramientas y omiten el bloque que lleva los movimientos y las expresiones. Ahora se recuperan ambos, tanto para los movimientos incluidos como para los personalizados ([#305](https://github.com/JuiceBoxxGames/utsuwa/pull/305), cierra [#298](https://github.com/JuiceBoxxGames/utsuwa/issues/298)).
- La sincronización labial abría tanto la boca con audio fuerte que la mandíbula atravesaba la cara, incluso en los avatares incluidos. Las cinco formas de boca se sumaban unas sobre otras; juntas, ahora abren como máximo una boca completa ([#303](https://github.com/JuiceBoxxGames/utsuwa/pull/303), cierra [#289](https://github.com/JuiceBoxxGames/utsuwa/issues/289)).
- El texto en negrita desaparecía de las respuestas y dejaba `**`, así que "the count is **42**" se mostraba como "the count is **" ([#302](https://github.com/JuiceBoxxGames/utsuwa/pull/302)).
- **Linux:** la entrada de voz no grababa nada en el AppImage, cuyo WebKitGTK incluido no puede grabar con MediaRecorder. Ahora graba en WAV en ese caso ([#285](https://github.com/JuiceBoxxGames/utsuwa/pull/285), cierra [#277](https://github.com/JuiceBoxxGames/utsuwa/issues/277)).
- **Linux:** la app de escritorio siempre denegaba el micrófono, y en equipos con un GStreamer más nuevo el AppImage no reproducía el audio de voz. La app ahora permite el acceso al micrófono en Linux, y el AppImage incluye sus propios plugins de GStreamer. El AppImage y sus actualizaciones crecen unos 11 MB ([#274](https://github.com/JuiceBoxxGames/utsuwa/pull/274), cierra [#273](https://github.com/JuiceBoxxGames/utsuwa/issues/273) y [#272](https://github.com/JuiceBoxxGames/utsuwa/issues/272)).

### Cambiado
- Conjunto de dependencias: Tauri 2.12.2 con plugin-fs 2.7.0 (que incluye una corrección de seguridad), three.js 0.186 y actualizaciones dentro del rango que resuelven 15 de 18 avisos de auditoría ([#283](https://github.com/JuiceBoxxGames/utsuwa/pull/283)).

## [0.20.3] - 2026-10-09

### Añadido
- Un interruptor **Puede ver imágenes** debajo del modelo en Configuración > Modelo LLM, para el modelo de chat y para el modelo de visión independiente. La nota debajo indica si el proveedor informó la respuesta, si se dedujo del nombre del modelo o si la definiste tú. Volver a la respuesta detectada borra tu elección. El clip sigue al interruptor del modelo que recibe las fotos ([#275](https://github.com/JuiceBoxxGames/utsuwa/pull/275)).

### Cambiado
- Utsuwa pregunta al proveedor qué modelos aceptan imágenes en lugar de comparar el nombre con una lista. Ollama, LM Studio y los proveedores estilo OpenRouter lo informan junto con sus listas de modelos, así que un modelo como Gemma 4 en LM Studio funciona sin actualizar la app. En OpenAI, Anthropic, Google y xAI, un modelo nuevo puede ver fotos salvo que sea uno conocido que solo entiende texto. DeepSeek sigue confiando solo en Flash, porque ignora las imágenes que no puede leer en lugar de devolver un error ([#275](https://github.com/JuiceBoxxGames/utsuwa/pull/275), cierra [#265](https://github.com/JuiceBoxxGames/utsuwa/issues/265)).

### Corregido
- Algunos modelos VRM se cargaban demasiado abajo en el encuadre, y solo se veía la parte superior del cuerpo. La limpieza de articulaciones sin uso aplicaba por segunda vez el propio desplazamiento de la malla, así que el avatar se colocaba a partir de límites incorrectos ([#264](https://github.com/JuiceBoxxGames/utsuwa/pull/264)).

## [0.20.2] - 2026-10-05

### Corregido
- En la app de escritorio, los servidores MCP en cualquier puerto distinto de 80 o 443 se rechazaban con "url not allowed on the configured scope". Eso incluía Home Assistant en `:8123` y servidores locales en puertos de desarrollo. El permiso de red de la app solo coincidía con los puertos por defecto; ahora permite cualquier puerto, que es lo que debía hacer ([#262](https://github.com/JuiceBoxxGames/utsuwa/pull/262)).

### Cambiado
- La app de escritorio funciona con Tauri 2.12, con los plugins de actualizador, HTTP, archivos, opener, atajos y procesos en sus últimas versiones 2.x ([#261](https://github.com/JuiceBoxxGames/utsuwa/pull/261)).
- Las compilaciones de release usan tauri-action v1, y CI usa versiones más nuevas de las acciones setup-node, pnpm, upload-artifact y rust-cache ([#260](https://github.com/JuiceBoxxGames/utsuwa/pull/260), [#218](https://github.com/JuiceBoxxGames/utsuwa/pull/218), [#219](https://github.com/JuiceBoxxGames/utsuwa/pull/219)).

## [0.20.1] - 2026-10-02

### Corregido
- En la app de escritorio, la página de configuración de Personaje desplazaba toda la ventana, así que tenía una barra de desplazamiento dentro de otra y también podía desplazarse lateralmente. Dos etiquetas de campo ocultas estaban fuera del área de desplazamiento propia de la página. Ahora solo se desplaza la página ([#258](https://github.com/JuiceBoxxGames/utsuwa/pull/258)).
- Las pruebas rápidas de Configuración > Desarrollador (Probar parpadeo, Sonrisa, Sorpresa, Tristeza y Boca abierta) no hacían nada. Usaban formas faciales que la mayoría de los modelos VRM no tienen, y además las caras automáticas de ánimo, parpadeo y sincronización labial las sobrescribían en el cuadro siguiente. Cada prueba ahora usa la expresión propia del modelo cuando no están las formas detalladas. Las pruebas y los deslizadores de expresión se mantienen por encima de las caras automáticas hasta que las restableces o sales de la página ([#258](https://github.com/JuiceBoxxGames/utsuwa/pull/258)).

## [0.20.0] - 2026-10-02

### Añadido
- **Tu propio prompt de sistema.** Configuración > Personaje tiene un nuevo campo Prompt de sistema que reemplaza el encuadre y las reglas incluidas al principio de cada prompt, en ambos modos. Si está vacío, se mantiene el valor por defecto, que el campo muestra como marcador de posición. **Partir del valor por defecto** lo copia para editarlo, y **Restablecer al valor por defecto** borra tu versión después de que confirmes. La memoria, el ánimo, el estado de la relación y el formato de respuesta se siguen añadiendo después, así que un prompt personalizado no puede romper las respuestas ([#253](https://github.com/JuiceBoxxGames/utsuwa/pull/253), cierra [#245](https://github.com/JuiceBoxxGames/utsuwa/issues/245)).
- Macros `{{char}}` y `{{user}}` en Personalidad y en el prompt de sistema, para que las tarjetas de personaje de otros frontends se peguen sin problemas. `{{char}}` se convierte en el nombre de tu compañera y `{{user}}` se convierte en "el usuario" ([#253](https://github.com/JuiceBoxxGames/utsuwa/pull/253)).
- **Un modelo aparte para las fotos.** Configuración > Modelo LLM > Visión envía las fotos a un modelo distinto, que las describe, y tu modelo de chat responde a partir de esa descripción sin recibir la imagen. Los modelos de chat que solo entienden texto pueden reaccionar a las fotos, y los tokens de imagen pueden ir a un modelo más barato o local. Si el modelo de visión no está configurado o no se puede alcanzar, la foto vuelve al cuadro de chat con un error; nunca recurre al modelo de chat. El aviso de privacidad nombra al proveedor que realmente recibe la foto ([#254](https://github.com/JuiceBoxxGames/utsuwa/pull/254), cierra [#244](https://github.com/JuiceBoxxGames/utsuwa/issues/244)).

### Cambiado
- La app web alojada permite hasta 240 peticiones de API por minuto por dirección IP. El uso normal queda muy por debajo; las compilaciones autoalojadas no cambian ([#251](https://github.com/JuiceBoxxGames/utsuwa/pull/251)).
- Nueva portada de la página de inicio y página de descarga, además de un registro de desarrollo en el blog ([#243](https://github.com/JuiceBoxxGames/utsuwa/pull/243)).

### Corregido
- La lista de modelos de DeepSeek estaba vacía. DeepSeek cambió el nombre de sus modelos (`deepseek-chat` ahora es `deepseek-flash`, además de `deepseek-v4-pro`), y la lista solo conservaba los nombres antiguos. `deepseek-flash` ahora puede ver fotos; `deepseek-v4-pro` solo entiende texto y lo indica ([#252](https://github.com/JuiceBoxxGames/utsuwa/pull/252), [#244](https://github.com/JuiceBoxxGames/utsuwa/issues/244)).
- El icono del proveedor DeepSeek era un símbolo de alerta, así que el proveedor parecía roto. Ahora muestra la ballena de DeepSeek ([#255](https://github.com/JuiceBoxxGames/utsuwa/pull/255)).
- Los cambios del personaje (nombre, personalidad, prompt de sistema) se guardan de inmediato. Antes, un cambio hecho justo antes de recargar o cerrar la ventana podía perderse ([#253](https://github.com/JuiceBoxxGames/utsuwa/pull/253)).
- Cuando el primer mensaje de un chat fallaba antes de que ella respondiera, una foto adjunta a ese mensaje se perdía en lugar de volver al cuadro de chat ([#254](https://github.com/JuiceBoxxGames/utsuwa/pull/254)).

## [0.19.2] - 2026-09-26

### Cambiado
- Los fallos temporales de los proveedores se reintentan automáticamente. Los límites de tasa, los servidores sobrecargados y las conexiones cortadas reciben hasta dos reintentos, después de 2 y 4 segundos o después del `Retry-After` propio del proveedor cuando es de 20 segundos o menos, con un breve aviso de "reintentando" mientras espera. Las claves incorrectas y las peticiones incorrectas nunca se reintentan, y tampoco una respuesta que ya empezó. Detener cancela la espera ([#241](https://github.com/JuiceBoxxGames/utsuwa/pull/241)).
- Un mensaje que falla antes de que ella responda vuelve al cuadro de chat, fotos incluidas, para que puedas reenviarlo sin volver a escribirlo y sin que la pregunta quede dos veces en el historial ([#241](https://github.com/JuiceBoxxGames/utsuwa/pull/241)).

### Corregido
- Los endpoints personalizados compatibles con OpenAI nunca podían adjuntar imágenes, ni siquiera con un modelo de visión como Gemini a través de un agregador. El clip ahora comprueba el nombre del modelo para estos endpoints, igual que hace con Ollama y LM Studio ([#240](https://github.com/JuiceBoxxGames/utsuwa/pull/240), corrige [#237](https://github.com/JuiceBoxxGames/utsuwa/issues/237)).
- Los errores de proveedores en la app web mostraban texto sin procesar como `Remote sent 401 response: {...}`. Ahora muestran el propio mensaje del proveedor, igual que la app de escritorio ([#241](https://github.com/JuiceBoxxGames/utsuwa/pull/241)).

## [0.19.1] - 2026-09-25

### Corregido
- Después de un gesto, el avatar nunca volvía del todo al reposo: el clip terminado se quedaba con peso completo y se mezclaba con el reposo, así que los brazos quedaban entre las dos poses. El gesto terminado ahora se desvanece mientras el reposo aparece ([#238](https://github.com/JuiceBoxxGames/utsuwa/pull/238)).
- El overlay de escritorio y la ventana principal mantenían conversaciones separadas después del arranque. Cada turno registrado ahora se comparte entre ventanas, así que ambas muestran la misma transcripción y el modelo ve el mismo historial ([#238](https://github.com/JuiceBoxxGames/utsuwa/pull/238)).

## [0.19.0] - 2026-09-25

Esta versión es la auditoría del código: tres tandas de trabajo de endurecimiento, limpieza y estructura, sin funcionalidades nuevas. Cada cambio se verificó en vivo antes del merge.

### Cambiado
- Las peticiones de chat siempre terminan: una cancelación por turno con un límite de 90 segundos sin actividad y un tope de 10 minutos, un botón Detener mientras se transmite una respuesta, y una escritura de recuerdo que ya no puede hacer fallar el turno ([#214](https://github.com/JuiceBoxxGames/utsuwa/pull/214)).
- Un solo transporte de LLM para el chat, la extracción de memoria y los momentos generados. En la compilación web alojada, la alternativa de extracción de memoria ahora pasa por la ruta del servidor, así que funciona con proveedores en la nube que bloquean las llamadas del navegador ([#223](https://github.com/JuiceBoxxGames/utsuwa/pull/223)).
- Los avisos emergentes son accesibles: un solo componente con una región activa, un botón real para descartar y un temporizador que se pausa al pasar el cursor y al recibir el foco. Las escenas de eventos son diálogos propiamente dichos que toman el foco, mantienen Tab dentro, se cierran con Escape y devuelven el foco ([#224](https://github.com/JuiceBoxxGames/utsuwa/pull/224)).
- Contraste corregido a nivel de tokens: el texto secundario supera 4.5:1 sobre todos los rellenos de la app, los controles dibujados sobre el azul de acento usan tinta oscura, el texto azul sobre rellenos neutros usa su propio token más oscuro, y los mensajes de error usan superficies de error. Una sola escala de radios para controles, paneles y diálogos ([#229](https://github.com/JuiceBoxxGames/utsuwa/pull/229)).
- El modo foto y el panel de cámara usan las pestañas, los controles segmentados y los tamaños de muestra compartidos, anuncian las capturas y devuelven el foco al cerrarse. El cajón móvil de la documentación atrapa el foco y se cierra con Escape ([#234](https://github.com/JuiceBoxxGames/utsuwa/pull/235)).
- Los ajustes de los módulos tienen tipos, con un objeto de valores por defecto cada uno; los guardados a los que les falta una clave ahora leen su valor por defecto ([#226](https://github.com/JuiceBoxxGames/utsuwa/pull/226)).
- El modelo de embeddings pasó a `@huggingface/transformers` 3. Los vectores son idénticos, así que no se reindexa nada. El runtime de ONNX ahora se incluye con la app en lugar de cargar un script desde un CDN ([#227](https://github.com/JuiceBoxxGames/utsuwa/pull/227)).
- Las páginas de índice de la documentación y del blog cargan solo el frontmatter, three.js queda en su propio fragmento en caché, y las páginas de configuración ya no lo descargan ([#225](https://github.com/JuiceBoxxGames/utsuwa/pull/225)).
- El onboarding reutiliza el estado de la configuración, así que cambiar de proveedor de TTS durante la configuración inicial ya no conserva el id de modelo del proveedor anterior ([#233](https://github.com/JuiceBoxxGames/utsuwa/pull/233)).
- Estructura interna: la app y el overlay comparten un único arranque de sesión; VrmModel, el bucle de envío del chat y la configuración de OmniVoice se dividen en módulos con pruebas; se eliminaron código muerto y ayudantes duplicados; la guía de MCP documenta las listas de permitidos de stdio y el flujo de confirmación de herramientas ([#230](https://github.com/JuiceBoxxGames/utsuwa/pull/230), [#231](https://github.com/JuiceBoxxGames/utsuwa/pull/231), [#232](https://github.com/JuiceBoxxGames/utsuwa/pull/232), [#234](https://github.com/JuiceBoxxGames/utsuwa/pull/235)).

### Corregido
- Los proxies de proveedores rechazan hosts privados, de loopback y de metadatos después de la resolución DNS y rechazan las redirecciones, lo que cierra vías para saltarse la protección contra SSRF ([#210](https://github.com/JuiceBoxxGames/utsuwa/pull/210)).
- Cabeceras de seguridad en todas las rutas, un alcance de archivos de escritorio más estrecho y una política de stdio para MCP con una lista de permitidos de líneas de comandos completas, una lista de permitidos de variables de entorno, límites de salida y una confirmación por servidor ([#213](https://github.com/JuiceBoxxGames/utsuwa/pull/213)).
- Borrar todos los datos elimina todos los almacenes y claves, los errores de cuota de almacenamiento se informan en lugar de ignorarse, y los recuerdos tienen un límite de longitud ([#212](https://github.com/JuiceBoxxGames/utsuwa/pull/212)).
- CI cancela las ejecuciones reemplazadas, y la suite de navegador omite el avatar en las pruebas que nunca lo miran, lo que reduce el trabajo de escritorio de unos 20 minutos a menos de 10 ([#211](https://github.com/JuiceBoxxGames/utsuwa/pull/211), [#228](https://github.com/JuiceBoxxGames/utsuwa/pull/228)).

### Notas de actualización
- Las compilaciones de escritorio son unos 21 MB más grandes porque el runtime de ONNX se incluye en lugar de descargarse desde un CDN. El modelo en sí se sigue descargando una sola vez desde Hugging Face en el primer uso.
- Las compilaciones web autoalojadas que ejecutan servidores MCP stdio deben definir `MCP_STDIO_ALLOWED_COMMANDS`; consulta la guía de MCP.

## [0.18.0] - 2026-09-24

### Añadido
- Biblioteca de animaciones: sube tus propios movimientos `.vrma`, descríbelos y deja que la compañera los use. Puede hacer un gesto por respuesta cuando encaja, con tiempos de espera para que nunca los repita en exceso. Los gestos incluidos vienen con nombres y descripciones aportados por @dezihh ([#196](https://github.com/JuiceBoxxGames/utsuwa/pull/196)).
- Animaciones base: elige qué movimientos de reposo alterna y dale un movimiento de "pensando" para la espera antes de una respuesta. Propuesto por @dezihh ([#198](https://github.com/JuiceBoxxGames/utsuwa/pull/198)).
- Reacciones faciales breves a petición: el modelo puede mostrar una expresión cuando el momento lo pide, superpuesta a la cara de ánimo en reposo. Propuesto por @dezihh ([#193](https://github.com/JuiceBoxxGames/utsuwa/pull/193)).
- Momentos de eventos personalizados: las escenas de aniversario y de historia las escribe la compañera a partir de sus recuerdos compartidos, en el idioma en que tú escribes. Los cambios de estado siempre provienen de la escena incluida, que se reproduce sin cambios cuando no hay proveedor o la generación falla. Se activa en Configuración > Pantalla. Propuesto por @dezihh ([#195](https://github.com/JuiceBoxxGames/utsuwa/pull/195)).
- Las compilaciones web autoalojadas pueden reenviar motores TTS locales (OmniVoice, Kokoro-FastAPI, openedai-speech) a través del servidor cuando el navegador está bloqueado por CORS, con `ALLOW_LOCAL_PROVIDER_HOSTS=true`. Propuesto por @dezihh ([#194](https://github.com/JuiceBoxxGames/utsuwa/pull/194)).

### Cambiado
- Orden del repositorio: las rutas de configuración obsoletas en errores y guías ahora nombran las páginas Modelo LLM, TTS y STT; se eliminaron recursos sin referencias (unos 22 MB) y CSS muerto; se pulieron los textos ([#199](https://github.com/JuiceBoxxGames/utsuwa/pull/199)).
- Las actualizaciones dentro del rango de svelte, SvelteKit y vite resuelven sus avisos de seguridad ([#200](https://github.com/JuiceBoxxGames/utsuwa/pull/200)).

### Notas de actualización
- Las animaciones personalizadas, los fondos subidos y los ajustes de animación se guardan en el dispositivo y no forman parte de la exportación del guardado.

## [0.17.0] - 2026-09-23

### Añadido
- Fish Audio está disponible como proveedor de TTS, con voces de su biblioteca oficial o cualquier id de voz. Las peticiones web pasan por una ruta de paso porque la API de Fish Audio no admite CORS; el escritorio lo llama directamente ([#183](https://github.com/JuiceBoxxGames/utsuwa/pull/183)).
- La cara en reposo del avatar sigue su estado de ánimo registrado, según la intensidad, con un interruptor en Configuración > Pantalla ([#185](https://github.com/JuiceBoxxGames/utsuwa/pull/185)).
- Sube tu propia imagen de fondo desde los controles de cámara. Se conserva localmente, aparece detrás del avatar y queda incluida en las fotos capturadas en modo habitación ([#188](https://github.com/JuiceBoxxGames/utsuwa/pull/188)).
- El tiempo máximo de transcripción para un servidor STT local se puede configurar en Configuración > Entrada de voz ([#184](https://github.com/JuiceBoxxGames/utsuwa/pull/184)).

### Cambiado
- Las páginas de configuración de LLM, TTS y Entrada de voz usan el diseño de secciones, las etiquetas y los campos compartidos introducidos en 0.16.0 ([#187](https://github.com/JuiceBoxxGames/utsuwa/pull/187)).
- El sitio de marketing tiene una nueva página de inicio, una página de descarga y una versión en japonés en `/ja` ([#186](https://github.com/JuiceBoxxGames/utsuwa/pull/186)).

### Corregido
- Una petición de transcripción que superaba el tiempo máximo de STT se trataba como una cancelación del usuario y fallaba sin mensaje. Ahora informa del tiempo agotado ([#184](https://github.com/JuiceBoxxGames/utsuwa/pull/184)).

## [0.16.0] - 2026-09-21

### Cambiado
- Una revisión de la interfaz en toda la app introduce un sistema de diseño compartido para modo claro y oscuro. Los rellenos neutros definen los controles y paneles, con acciones principales en `#04B2FD` y texto e iconos blancos sobre los controles azules.
- La configuración, los desplegables, los diálogos, los controles de fotos, el chat y el overlay de escritorio comparten el estilo de los componentes. `DESIGN.md` documenta la paleta, el espaciado, el comportamiento del foco y las reglas de diseño.
- La configuración de Personaje separa Perfil de Estado y actividad. El popup de ánimo, la página de configuración y el overlay usan el mismo resumen del estado de la compañera.
- El onboarding presenta pasos más pequeños para avatar, nombre, modo, chat y voz, y conserva su ilustración y el estilo de las tarjetas. Los servicios opcionales se pueden configurar más tarde.
- Se eliminaron componentes obsoletos y estilos duplicados de la interfaz anterior.

### Corregido
- Los mensajes de la ventana de chat tienen globos con relleno, y los campos de texto compuestos muestran un único indicador de foco alrededor de todo el control.
- La finalización del onboarding se guarda antes de salir de la configuración inicial, lo que evita que vuelva a abrirse después de recargar.
- Los controles del overlay admiten acceso por teclado y táctil, sincronizan la apariencia con la ventana principal e informan de una navegación fallida sin ocultar a la compañera.

## [0.15.0] - 2026-09-18

### Añadido
- Herramientas MCP en el chat de la compañera, aportadas por @dezihh en [#177](https://github.com/JuiceBoxxGames/utsuwa/pull/177). El escritorio se conecta directamente a servidores MCP HTTP. Los despliegues web autoalojados pueden activar servidores HTTP y stdio.
- Configuración > MCP gestiona servidores, autenticación bearer y detección de herramientas. Las herramientas de voz siguen funcionando junto a las llamadas MCP.

- Una ventana de chat acoplada y un compositor inmersivo comparten los controles de mensajes y las estadísticas de la compañera. El desplazamiento de la cámara se conserva por separado para la vista principal y la del overlay.
- Un espacio de trabajo de Memoria combina el grafo, los datos guardados, las sesiones y la configuración, con enlaces desde los detalles del grafo a cada dato.
- Un bloqueo opcional de suspensión de pantalla mantiene despiertos los dispositivos compatibles mientras la app está visible.

### Cambiado
- La configuración comparte controles y estilos adaptables entre proveedores y MCP. Los controles del chat admiten foco por teclado y copia accesible.

### Corregido
- Las peticiones MCP mantienen las credenciales en el origen configurado, rechazan direcciones de metadatos y aplican tiempos máximos mientras leen las respuestas. Las sesiones HTTP caducadas se reconectan una vez, y las respuestas SSE coinciden con la petición pendiente.
- Las rondas de herramientas conservan la pregunta original y mantienen juntas las respuestas de las herramientas cuando están activadas las copias opcionales de mensajes del usuario.

### Notas de actualización
- MCP sigue desactivado por defecto en la web. Quienes operan el servicio pueden activarlo con `MCP_ENABLED=server`; stdio además requiere una lista explícita de comandos permitidos. Protege con autenticación los despliegues web que lo activen. Consulta la [guía de MCP](https://docs.utsuwa.ai/docs/guides/mcp).
- El escritorio solo admite servidores MCP HTTP. Anthropic todavía no admite el ciclo de herramientas MCP.

## [0.14.0] - 2026-09-09

### Añadido
- OmniVoice puede cambiar de idioma y de voz dentro de una respuesta. Configura un idioma alternativo con su propia voz predefinida o clonada, velocidad y ajustes de síntesis en Configuración > Voz (TTS). Un botón de prueba reproduce la voz alternativa, y su perfil se prepara en segundo plano. Aportado por @dezihh en [#154](https://github.com/JuiceBoxxGames/utsuwa/pull/154).
- Las llamadas nativas opcionales a herramientas de voz requieren un idioma para cada segmento. La detección local de idioma ayuda a validar las etiquetas de idioma y a dirigir el habla a la voz configurada. El marcado de voz en línea sigue disponible para modelos sin soporte de herramientas, incluido Anthropic.

### Cambiado
- Las páginas de inicio, descarga, blog y documentación tienen diseños y navegación actualizados, con imágenes adaptables y descargas de imágenes más pequeñas.
- OmniVoice prepara segmentos cortos en idiomas extranjeros para reducir palabras silenciosas o tragadas, y admite marcadores de habla expresiva sin mostrarlos en el chat.

### Corregido
- El chat y el habla en streaming ahora manejan marcado fragmentado, bloques de razonamiento, estado interno y etiquetas de recordatorios sin filtrar texto de control al diálogo. El diálogo normal, los apóstrofos y los números decimales sobreviven a la limpieza del habla.
- La reproducción de voz en cola mantiene funcionando la sincronización labial del avatar.
- La vista del avatar muestra una alternativa cuando WebGL no está disponible, en lugar de fallar al crear el renderizador.

### Notas de actualización
- Actualiza y reinicia tu proxy local de OmniVoice para usar los nuevos parámetros de síntesis. Quienes usan Docker deben reconstruir la imagen después de descargar el código actualizado. Consulta la [guía de OmniVoice](https://docs.utsuwa.ai/docs/guides/omnivoice#updating-the-proxy-after-code-changes).
- El habla multilingüe está en beta, con más pruebas en alemán, español e inglés. Los demás idiomas están menos maduros, y las palabras extranjeras muy cortas todavía pueden producir audio débil o ausente.
- Si tu modelo rechaza las herramientas de voz o pronuncia respuestas mixtas de texto y herramientas fuera de orden, desactiva **Forzar idioma por segmento** en la configuración de OmniVoice.

## [0.13.2] - 2026-08-25

### Corregido
- **Tu voz de ElevenLabs ahora es realmente tuya**: el campo de Voice ID personalizado guardaba en un ajuste que el pipeline de voz nunca leía, así que todos escuchaban la voz por defecto sin importar lo que pegaran. El campo ahora controla la voz que se reproduce, ofrece las voces incluidas como sugerencias, conserva cualquier ID que ya hubieras introducido, y un ID incorrecto te lo indica en lugar de recurrir en silencio a otra voz. Reportado por @Jessika07.
- El desplegable de modelos de TTS ya no olvida tu selección cada vez que abres la pestaña.
- **Descargar archivo de guardado funciona en la app de escritorio**: escribe el archivo directamente en tu carpeta de Descargas y te muestra el nombre del archivo. Además, un perfil nuevo no podía exportar en absoluto, ni en web ni en escritorio; eso también está corregido.

## [0.13.1] - 2026-08-03

### Añadido
- **Diseña tu voz de OmniVoice**: OmniVoice estrenó un panel de configuración completo. Elige un idioma y una voz predefinida lado a lado, o describe la voz que quieres por género, edad, tono y acento y deja que la construya. Deslizadores de velocidad y calidad de síntesis, un botón Probar que pronuncia una frase en el idioma activo y un botón Regenerar para cuando una voz se desvía y quieres una nueva. Las voces ahora conservan un perfil persistente, así que quien habla suena como la misma persona de una oración a otra en lugar de cambiar entre tomas. También puedes clonar una voz a partir de unos segundos de audio de referencia, gestionar tus clones y alternar entre los modos sintético y clonado. Aportado por @dezihh.

### Corregido
- **Vuelve a hablar en los iPhone**: iOS Safari exige que el audio empiece dentro de tu toque, y su voz llegaba lo bastante tarde como para ser rechazada, en silencio. El pipeline de audio ahora se desbloquea en el momento en que pulsas enviar, así que el TTS funciona en iOS con todos los proveedores. Hay algo que la corrección no puede hacer: si el interruptor de silencio está activado, iOS la silencia de todos modos. Revisa el interruptor antes de suponer que no tiene nada que decir.
- Los archivos de animación se descargan una vez y se reutilizan en lugar de volver a descargarse en cada ciclo de reposo. Menos tráfico de red, transiciones más rápidas.

## [0.13.0] - 2026-07-28

### Añadido
- **OmniVoice, una voz local que habla muchos idiomas**: un nuevo proveedor de TTS sin clave que se ejecuta por completo en tu propia máquina, sin cuenta en la nube ni clave de API. Elígelo en Configuración > Voz (TTS), escoge una de las trece voces predefinidas, define un idioma y una velocidad, y ella habla. Necesita un pequeño proxy que ejecutas tú, incluido en `tools/omnivoice` con una configuración de Docker tanto para máquinas NVIDIA como para CPU. La [guía de configuración](/docs/guides/omnivoice) te acompaña paso a paso. Una GPU NVIDIA lo hace rápido; la CPU funciona, pero se toma su tiempo. Aportado por @dezihh.
- **Puedes ver si tu servidor de voz local está despierto**: los proveedores de TTS local ahora muestran un pequeño punto verde o rojo en el desplegable de proveedores, así sabes de un vistazo si lo que hay al otro lado realmente está funcionando antes de enviar un mensaje y esperar en silencio. Aportado por @dezihh.

### Cambiado
- El proxy de OmniVoice escucha en el puerto 8881 en lugar de 8880, así puede convivir con un servidor Kokoro u openedai-speech sin que ambos peleen por la misma dirección.
- El proxy de OmniVoice se publica solo en localhost. No tiene contraseña y acepta peticiones desde cualquier lugar, así que permanece en tu máquina salvo que lo abras deliberadamente. La guía de configuración muestra el cambio de una línea si quieres alcanzarlo desde otro dispositivo, y lo que aceptas al hacerlo.

### Corregido
- Quienes usan Docker Desktop en Mac y Windows ya pueden alcanzar el proxy de OmniVoice. La configuración anterior del contenedor usaba un modo de red que solo funcionaba en Linux y no hacía nada en silencio en los demás sistemas.

## [0.12.1] - 2026-07-19

### Licencia
- Utsuwa ahora tiene licencia AGPL-3.0-or-later. Todo lo que podías hacer antes lo sigues pudiendo hacer: usarla, cambiarla, autoalojarla, compartirla. La única regla nueva es para quienes distribuyen un Utsuwa modificado a otras personas, incluso como servicio alojado: sus cambios también tienen que seguir siendo abiertos. Las versiones hasta la 0.12.0 siguen siendo MIT.

### Añadido
- **La ventana de chat creció**: la antigua barra lateral ahora es una ventana propiamente dicha, al estilo mensajería, con el campo de escritura acoplado dentro. Escribe donde lees. Arrástrala a cualquier parte desde el encabezado, cambia su tamaño desde cualquier borde o esquina, acóplala a cualquiera de los lados, y recuerda exactamente dónde la dejaste. En teléfonos se abre en la parte baja de la pantalla para que su cara siga a la vista por encima de la conversación. Si alguna vez queda fuera de la pantalla, un botón Restablecer posición en Configuración > Pantalla la trae de vuelta.
- **Ella te cuenta lo que está haciendo**: los puntos de escritura desaparecieron. Mientras una respuesta está en camino, ahora ves un brillo suave que narra el paso real: Recordando mientras revisa tu historial, Mirando tu foto cuando le has mostrado una, y Pensando mientras escribe. Nada de teatro falso: las etiquetas siguen el pipeline real.
- **Las respuestas se revelan palabra por palabra**: sus mensajes aparecen una palabra a la vez en lugar de todos de golpe, tanto en el globo como en la ventana de chat. Elige el ritmo (o desactívalo) en Configuración > Pantalla > Revelado de texto. Respeta las preferencias de movimiento reducido.
- **Ella reacciona cuando mueves la cámara**: orbitar o mover bruscamente la cámara ahora envía una ondulación por su pelo, su ropa y cualquier otra cosa con física, en la vista principal y en el modo foto. Su cuerpo se mantiene firme; solo se mueven las partes blandas. El deslizador de Movimiento existente regula el efecto.
- **Ubicación de la barra flotante**: la barra de escritura puede estar a la izquierda, al centro o a la derecha del borde inferior, en Configuración > Pantalla > Barra flotante.

### Cambiado
- Los modos de visualización tienen nombres nuevos: Inmersivo (globo junto a su cabeza), Ventana de chat, Ambos y Desactivado. Tu preferencia guardada se mantiene sin cambios.
- Escribir un mensaje largo ahora avanza en una sola línea en lugar de apilar filas, tanto en la barra flotante como en la ventana de chat.
- La barra de escritura y el botón de ánimo pasaron a la superficie gris más suave del sistema de diseño, y la barra mantiene exactamente su tamaño al alternar entre escribir y usar la entrada de voz.
- La página de configuración de Pantalla se limpió para coincidir con sus hermanas: paneles sin bordes y el mismo interruptor que se usa en todas partes.

### Corregido
- Cambiar el tamaño de la ventana de chat después de cerrarla y volver a abrirla ya no se resiste. Ahora se puede cambiar el tamaño desde todos los bordes y esquinas, y la ventana se vuelve a ajustar cuando cambia el tamaño de la ventana del navegador.
- Arrastrar una foto mientras la ventana de chat está abierta ahora resalta la propia ventana en lugar de un fantasma de la barra flotante oculta.
- La barra flotante ya no se desplaza del centro al abrir la bandeja de estado de la compañera.

## [0.12.0] - 2026-07-17

### Añadido
- **Páginas de configuración dedicadas para LLM, TTS y STT**: la configuración de los servicios de IA salió de la página de Personaje y pasó a tres páginas específicas en la barra lateral de configuración, así que encontrar el selector de modelos ya no implica desplazarse por los ajustes de personalidad. El botón de actualizar junto a la lista de modelos ahora siempre vuelve a consultar al proveedor en lugar de servir una lista en caché. Aportado por @dezihh.
- **Retraso del indicador de escritura y tono de espera**: dos nuevas opciones en Configuración > Pantalla > Indicador de escritura. Define un retraso para que los puntos de escritura solo aparezcan cuando una respuesta realmente tarda, y opcionalmente activa un suave aviso de dos notas que suena mientras ella piensa. Ambas están desactivadas por defecto. Aportado por @dezihh.

### Cambiado
- **Empieza a hablar antes**: las respuestas largas ahora se sintetizan y se pronuncian oración por oración en lugar de como un solo bloque, así que la primera oración puede reproducirse mientras el resto todavía se está generando. Para las voces en la nube, esto significa unas pocas peticiones de TTS más pequeñas por respuesta en lugar de una grande, con un máximo de dos a la vez para mantenerse dentro de los límites de concurrencia del proveedor. Si una oración no se puede sintetizar, el resto igual se reproduce y el error aparece como un aviso en lugar de ignorarse. Esto también sienta las bases para proveedores de TTS en streaming en una versión futura. Aportado por @dezihh.
- CI ahora ejecuta una compilación de producción completa junto con las comprobaciones de tipos y las pruebas, así que los fallos que solo aparecen al compilar no pueden pasar con comprobaciones en verde.

## [0.11.0] - 2026-07-09

### Añadido
- **Barra lateral del historial de chat**: un panel flotante, arrastrable y redimensionable con la conversación completa, con modos de visualización (globo, barra lateral, ambos o desactivado) y una nueva página Configuración > Pantalla. Arrástralo desde el encabezado, cambia su tamaño desde la esquina, acóplalo a cualquier borde; la posición y el tamaño se conservan. En el modo solo barra lateral, un panel cerrado se vuelve a abrir cuando ella empieza a responder, para que nunca te pierdas una respuesta. Aportado por @dezihh.

### Corregido
- Las fotos tomadas en el Modo foto en la app de escritorio ahora llegan a tu carpeta de Descargas, el mismo lugar donde las guarda la app web. Antes, las capturas de escritorio se guardaban solo en el almacenamiento interno sin nada visible que lo mostrara.

## [0.10.0] - 2026-07-09

### Añadido
- **Modo foto**: el botón de cámara ahora abre un modo foto completo en lugar de tomar una captura instantánea. Dale una pose de una biblioteca de poses que sigue creciendo, elige su expresión, escoge un fondo, añade un filtro de color, viñeta o un marco polaroid o de película, coloca stickers que puedes arrastrar sobre la foto y captura en alta resolución con un disparo rápido o un temporizador de 3 segundos. Un panel compacto con pestañas mantiene todos los controles en la esquina, fuera de tu foto, y todo lo que ves en la vista previa es exactamente como queda la foto guardada. El seguimiento de cabeza también está incluido: actívalo y ella sigue tu cámara con los ojos y el mentón mientras mantiene una pose.
- **Recordatorios y temporizadores**: pídele que te recuerde algo ("recuérdame en 10 minutos que me estire") y lo programará, lo mencionará cuando se active y detectará los temporizadores que vencieron mientras la app estaba cerrada. Los recordatorios pendientes y activados viven en un nuevo desplegable de alarmas en la barra superior. Funciona en la app principal y en el overlay de escritorio. Aportado por @dezihh.
- **Ella reacciona al tacto**: tócala, en la vista normal o en el modo foto, y responde con una expresión y una pequeña ondulación física en su pelo y su ropa. Cómo reacciona depende de dónde la toques y de cuánta cercanía haya entre ustedes: al principio se pone nerviosa con facilidad, y las reacciones más cálidas son algo que te ganas.
- **Fondos de escena**: el fondo detrás de ella ahora lo puedes cambiar tú, en el panel de controles. Degradados pastel como Sakura, Durazno y Lavanda, y patrones simpáticos como lunares, corazones, destellos, rayas de caramelo y cuadros vichy. Tu elección se mantiene entre reinicios, y las fotos tomadas en modo Habitación lo capturan fielmente.
- **Intensidad de la física**: un deslizador de Movimiento en el panel de controles, de Sutil a Vivo, regula cuánto responden al movimiento su pelo, su falda y todo lo demás que el autor del modelo preparó. Cada modelo conserva su propio ajuste; el deslizador solo gira el control.

### Corregido
- La física spring-bone ya no se descontrola después de volver a enfocar una pestaña o de arrastrar la ventana durante mucho tiempo; el peor cuadro que ve la física ahora es uno tranquilo.
- Los recordatorios activados ya no cuentan como una interacción tuya: no pueden hacer avanzar la relación, reiniciar el reloj de tiempo de ausencia ni crear recuerdos, y el resumen de "la última vez que hablaste" vuelve a funcionar después de cada reinicio.

### Cambiado
- **El sistema de recordatorios ahora tiene en cuenta varias ventanas**: la app principal y el overlay de escritorio coordinan los temporizadores activados mediante `BroadcastChannel`, así que el icono de alarma se actualiza en todas las superficies abiertas. La reacción del LLM sigue ejecutándose exactamente una vez, a cargo de la ventana que reclama el recordatorio de forma atómica.
- **Los recordatorios activados y perdidos ahora sobreviven a una recarga del navegador**: los recordatorios permanecen en el desplegable de alarmas hasta que los descartas; el estado de descartado se guarda en IndexedDB.

## [0.9.2] - 2026-07-07

### Añadido
- **Vista previa temporal de VRM en las herramientas de desarrollo**: sube un archivo .vrm y previsualízalo en el visor sin guardar nada. El modelo vive solo en memoria, y tu avatar real vuelve automáticamente cuando sales de la página o haces clic en Restaurar original. Aportado por @dezihh.

### Corregido
- Con una Ventana de contexto configurada, un mensaje demasiado grande en el historial de chat (un pegado grande, por ejemplo) ya no se escapa del recorte ni desborda la ventana del modelo. El mensaje que rompe el presupuesto ahora se descarta junto con todo lo anterior, mientras que tu mensaje más reciente siempre se conserva.

### Cambiado
- La página de inicio ahora muestra el modo RA entre las funcionalidades destacadas, con una captura real desde un dispositivo Android.

## [0.9.1] - 2026-07-06

### Añadido
- **Endpoints compatibles con OpenAI, de primera clase**: el proveedor Compatible con OpenAI ahora detecta automáticamente los modelos de tu endpoint (incluido un Ollama local), los ofrece en un desplegable con búsqueda y expone parámetros avanzados: temperatura, top P, máximo de tokens y penalizaciones de presencia y frecuencia. Aportado por @dezihh.
- **Control de la ventana de contexto**: un nuevo ajuste Ventana de contexto en Servicios de IA y en el onboarding, para todos los proveedores de LLM. Cuando está activado, la inyección de memoria se ajusta a la ventana de tu modelo (los modelos locales pequeños reciben una capa de memoria ligera; los modelos más grandes reciben más turnos y datos) y el historial de chat más antiguo se recorta para que los prompts quepan, conservando siempre la personalidad y tu mensaje más reciente. Déjalo desactivado y el comportamiento no cambia. También aportado por @dezihh: esta versión incluye nuestras primeras contribuciones de la comunidad, gracias.

### Corregido
- Endpoints personalizados compatibles con OpenAI: una URL base introducida sin /v1 ahora funciona para el chat, no solo para el desplegable de modelos, y los endpoints sin clave ya no reciben una cabecera Authorization inventada que las pasarelas estrictas rechazaban.
- Cambiar de proveedor de TTS ya no arrastra la voz del proveedor anterior, lo que podía hacer que el nuevo proveedor fallara en silencio con una voz que no conoce. La voz ahora se restablece a la predeterminada del nuevo proveedor, y los fallos de reproducción muestran un breve mensaje que nombra el problema real en lugar de que la compañera simplemente se quede callada.

## [0.9.0] - 2026-07-05

### Añadido
- **Ahora ella nota la distancia**: si la relación se debilita después de una ausencia larga, la etapa ya no baja en silencio. Las pequeñas caídas se mantienen estables, y un distanciamiento real se reconoce en una nueva conversación "Distanciándonos", donde ella te cuenta cómo se siente y tú eliges cómo responder.
- **Memoria que habla tu idioma**: el modelo de memoria en el dispositivo ahora es multilingüe, así que las compañeras recuerdan y recuperan recuerdos correctamente en japonés, coreano, ruso y más, no solo en inglés. Los recuerdos existentes se reindexan automáticamente (ver nota más abajo).
- **Chatear en otros idiomas ahora cuenta**: los mensajes escritos en escrituras no latinas antes casi no movían la relación, porque las mecánicas solo entendían inglés. La propia lectura que hace el modelo de la conversación ahora tiene todo el peso para esos mensajes.

### Corregido
- Rechazar la confesión ya no bloquea de forma permanente la progresión de la relación, y las ventanas principal y de overlay ya no sobrescriben el progreso de la otra.
- Abrir la app durante el segundo día de una ausencia ya no se traga el reencuentro: los efectos del tiempo de ausencia ahora se aplican cuando realmente vuelves, no a un momento que no contaba.
- Las rachas sobreviven a los cambios de horario de verano y a los cambios del reloj del dispositivo, y disculparte con tu compañera ya no se interpreta como negatividad.
- Las observaciones repetidas se combinan en un solo recuerdo en lugar de llenar el libro de recuerdos con casi duplicados, así que la recuperación se mantiene precisa en relaciones largas.
- Ventanas emergentes de eventos corregidas: ya no hay una zona de clic muerta en el diálogo ni fallos al cerrarlas en el momento equivocado.

### Cambiado
- Respuestas en streaming más fluidas y arranque más rápido para colecciones con varios avatares personalizados.
- La página de configuración del personaje se reconstruyó a partir de un solo archivo de 2300 líneas en secciones específicas, con un comportamiento idéntico.
- Cada cambio ahora ejecuta la suite completa de pruebas (197 pruebas) y las comprobaciones de tipos en CI antes de poder mergearse.

### Nota para usuarios existentes
En el primer arranque después de esta actualización, Utsuwa descarga el nuevo modelo multilingüe de memoria (unos 100 MB, una sola vez, y luego queda en caché) y reindexa tus recuerdos guardados en segundo plano. Todo sigue funcionando durante la reindexación; la recuperación de recuerdos se apoya brevemente en la coincidencia de palabras clave hasta que termina.

## [0.8.0] - 2026-07-04

### Añadido
- **Cámara que se ajusta sola**: la cámara ahora encuadra cada modelo según sus proporciones reales al cargarlo (cabeza cerca de la parte superior de la pantalla, recorte alrededor del muslo), así que tanto los modelos altos como los bajos quedan bien sin ningún ajuste.
- **Ajustes de cámara en vivo**: deslizadores de zoom, altura y campo de visión en un popover que ajusta la escena en tiempo real, con un restablecimiento al valor ajustado por defecto. Se acabaron los viajes a la página de configuración. Los ajustes se conservan, y tu antigua preferencia de distancia de cámara se migra automáticamente.
- **Grupo de ajustes**: el botón superior derecho se expande en una columna ordenada con las páginas de configuración, los controles de cámara, el interruptor de tema (ahora un único botón que alterna: sistema, claro, oscuro) y RA.
- **Modo RA (WebXR)**: en Android Chrome y en navegadores de visores, coloca a tu compañera en tu suelo real con la cámara como fondo: se coloca sola mediante detección del suelo, un dedo la arrastra, dos dedos pellizcan para cambiar su tamaño, y la interfaz de chat sigue visible. En dispositivos sin WebXR (incluidos los iPhone), el botón de RA abre una guía en su lugar.
- **Redimensionar y bloquear el overlay**: pasa el cursor sobre el overlay de escritorio para ver un marco suave, arrastra la pestaña de la esquina superior izquierda para cambiar el tamaño de la ventana (tu tamaño se recuerda) y bloquea su posición para que los clics no puedan arrastrar la ventana.
- **Perfil de cámara del overlay**: el modo overlay conserva sus propios ajustes de zoom, altura y campo de visión, independientes de la app principal, ajustables desde el nuevo riel que aparece al pasar el cursor.

### Cambiado
- **El habla del overlay ahora es legible**: las respuestas aparecen en un globo de diálogo acoplado encima de los controles inferiores, en lugar de perseguir la cabeza de una ventana que a su vez se mueve.
- Se eliminó la página de configuración de Pantalla; sus dos controles (tema y cámara) pasaron al grupo de ajustes.

### Corregido
- **Caída de fotogramas al pasar el cursor sobre el overlay**: pasar el cursor sobre el overlay ejecutaba un costoso raycast del modelo en cada movimiento del ratón para una función que estaba desactivada; se eliminó, y pasar el cursor ya no produce tirones (esto se notaba más en Windows).

## [0.7.2] - 2026-07-04

### Cambiado
- **Renovación de la escena del visor**: un escenario limpio y minimalista para tu compañera, con una única luz principal blanca y el tone mapping desactivado para que los modelos MToon se rendericen con sus colores originales, un fondo blanco puro (claro) / casi negro (oscuro) con un suelo de estudio suave, y controles de órbita libres con desplazamiento y zoom sin restricciones.
- **Nuevos avatares por defecto**: Tsuki, Yuki y Momo (modelos de muestra de VRoid Project) reemplazan al modelo incluido anterior. La licencia de cada modelo está documentada en `static/models/README.md`.

### Corregido
- **Las miniaturas de los modelos ya no alternan entre renders en pose T y retratos**: las vistas previas ahora usan siempre la miniatura incluida en el modelo, y la generación ya no compite con la restauración del almacenamiento al arrancar.
- **Error legible cuando una URL base compatible con OpenAI apunta a un sitio web**: en lugar de un muro de HTML sin procesar, el chat ahora muestra una breve indicación para revisar la URL base.

### Añadido
- Páginas de **Política de privacidad y Términos de uso** en el sitio web, enlazadas desde el pie de página.

## [0.7.1] - 2026-07-03

### Corregido
- **El onboarding ahora configura endpoints compatibles con OpenAI**: al seleccionar el proveedor Compatible con OpenAI durante la configuración inicial no aparecía ningún campo para completar. Ahora ofrece una clave de API opcional, una URL base y un modelo, y no te deja continuar hasta que se definan una URL base y un modelo.

### Añadido
- **Entrada de voz durante el onboarding**: un nuevo paso opcional de Entrada de voz (STT) te permite configurar un servidor Whisper local, Groq u OpenAI mientras empiezas, igual que ya ofrecía la página de configuración.

## [0.7.0] - 2026-07-03

### Añadido
- **Endpoint de LLM personalizado compatible con OpenAI**: apunta Utsuwa a cualquier API compatible con OpenAI (OpenRouter, Together, Mistral, Perplexity, un vLLM local, LiteLLM y más) con una URL base, una clave de API opcional y el modelo que elijas.
- **Voz a texto local**: ejecuta la entrada de voz por completo en tu máquina con cualquier servidor Whisper compatible con OpenAI (Speaches, faster-whisper-server, whisper.cpp). El audio nunca sale de tu dispositivo, y no hay clave de API ni costo por minuto. Incluye una nueva guía de configuración de STT local.
- **Voz a texto de OpenAI (Whisper)**: el Whisper en la nube de OpenAI ahora es una opción de entrada de voz junto a Groq, un servidor local y la Web Speech API del navegador.
- **Vista previa de animaciones para desarrolladores**: el desplegable de animaciones del panel de desarrollador ahora lista los clips de gestos incluidos para que puedas activarlos directamente.

### Corregido
- **La progresión de la relación ya no se estanca en Interés romántico**: aceptar un momento clave (como la confesión) ahora hace avanzar la etapa correctamente, así que Citas, Comprometida y Alma gemela son alcanzables.
- **Las conversaciones se recuerdan**: los turnos de chat y las sesiones ahora se guardan en el almacenamiento local, así que el historial y la memoria de tu compañera sobreviven a las recargas.
- **Manejo del tiempo de ausencia**: el deterioro del ánimo y la relación, que ocurre una vez por ausencia, ya no se acumula al cargar, así que volver después de una pausa se siente natural en lugar de un castigo.
- **La importación de guardados ahora es atómica** y elimina duplicados al combinar, así que importar un respaldo ya no puede aplicarse a medias ni crear datos, sesiones o eventos duplicados.
- **Respuestas más limpias y paridad del overlay**: se corrigió un caso en el que la salida truncada del modelo podía filtrar JSON sin procesar al diálogo, y el overlay de escritorio ahora usa el mismo pipeline de respuestas que la app principal.
- El onboarding empieza con una personalidad por defecto amigable, ya no se cierra cuando haces clic dentro de él y restaura tu etapa de relación guardada sin bajarla.
- Una serie de correcciones menores y limpieza de código muerto a partir de una auditoría completa del código (manejo de atajos, manejo del modelo y la velocidad de TTS, streaming de respuestas y varios casos límite de avatar y memoria).

### Seguridad
- **Protección contra SSRF**: la API alojada bloquea las peticiones a direcciones privadas, de loopback y de metadatos de la nube hechas mediante URL de proveedores proporcionadas por el cliente.
- Las acciones del workflow de release están fijadas a SHA de commits.

### Cambiado
- Se consolidaron las URL base por defecto de los proveedores y el pipeline de turnos de la compañera en fuentes compartidas únicas para reducir divergencias.
- Se actualizaron el README y la documentación (opciones de STT, lista de proveedores, hoja de ruta y agradecimientos) para que coincidan con la app actual.

> Las versiones 0.5.x y 0.6.x se publicaron sin entradas en el registro de cambios durante una etapa de iteración rápida; todo lo de ese período se resume en las notas de 0.7.0 de arriba.

## [0.4.0] - 2026-06-29

### Añadido
- **Texto a voz local**: conecta cualquier servidor TTS compatible con OpenAI (Kokoro-FastAPI, openedai-speech) para tener una voz de compañera autoalojada sin clave de API. Nuevo proveedor "TTS local" con ajustes de voz, modelo y URL base, además de una guía de configuración.

### Corregido
- La app de escritorio ahora arranca de forma confiable en la app en **macOS** (y en todas las plataformas). El arranque anterior tenía una condición de carrera en WebKit de macOS; la ventana ahora se abre directamente en la app, con el enrutamiento controlado por una opción en tiempo de compilación para que la página de inicio y la documentación nunca sean accesibles dentro de la ventana de escritorio.
- El enlace "Docs" del modal de información ahora apunta al subdominio de documentación (docs.utsuwa.ai) y se abre en el navegador del sistema en escritorio.
- El logotipo del modal de información ahora es una marca limpia (azul en modo claro, blanco en oscuro) sin el contenedor de la insignia.
- La notificación de actualización de escritorio ahora aparece desde la parte superior de la ventana.
- OpenAI TTS ahora respeta el modelo seleccionado en lugar de usar siempre `tts-1`.

## [0.3.1] - 2026-06-28

### Corregido
- La app de escritorio ahora se abre directamente en la app en lugar de la página de inicio de marketing.
- Los enlaces a la página de inicio, la documentación y el blog dentro de la app de escritorio se abren en el navegador del sistema en lugar de navegar dentro de la ventana de la app.

## [0.3.0] - 2026-06-28

### Añadido
- Compilaciones de escritorio multiplataforma para **macOS, Windows y Linux**, generadas automáticamente por CI en cada versión etiquetada
- Actualizaciones automáticas dentro de la app de escritorio: una comprobación discreta al iniciar, un banner de actualización poco intrusivo con el progreso de descarga y una opción manual "Buscar actualizaciones" en el diálogo Acerca de
- Aplicación de escritorio Tauri con modo overlay transparente (macOS, Windows y Linux)
- Modo overlay transparente con ventana siempre encima
- Posicionamiento del personaje de la compañera arrastrándolo
- Icono de chat flotante con barra de escritura expandible
- Cambio de ventana entre la app principal y el modo overlay
- Capa de detección de plataforma (`isTauri()` / `isWeb()`)
- Infraestructura de atajos globales (atajos Ctrl+Shift)
- Proveedor STT Groq (Whisper) para entrada de voz en todas las plataformas, incluido escritorio

### Técnico
- `.github/workflows/release.yml`: pipeline de release multiplataforma (macOS universal, Windows, Linux) al hacer push de una etiqueta `v*`
- `src-tauri/`: proyecto Tauri v2 con backend en Rust, plugins de actualizador y procesos, y artefactos firmados del actualizador
- `src/lib/stores/updater.svelte.ts` / `src/lib/components/updater/UpdateBanner.svelte`: flujo de actualización e interfaz del banner
- `src/lib/services/platform/`: capa de abstracción de plataforma
- `src/routes/overlay/`: ruta y componentes del modo overlay
- `src/lib/stores/overlay.svelte.ts`: gestión del estado del overlay
- `src/lib/services/stt/groq-stt.ts`: servicio STT de Groq
- `src/lib/stores/stt.svelte.ts`: store de STT con selección automática (Groq si hay una clave configurada; si no, Web Speech)

## [0.2.5] - 2026-05-29

### Corregido
- Se corrigió la detección de modelos locales de Ollama y LM Studio desde el navegador, obteniendo los modelos locales instalados desde el dispositivo del usuario en lugar de depender de nombres de modelo escritos o por defecto.
- Se corrigió la confusión por el error `model not found` de Ollama, exigiendo que el usuario seleccione un modelo instalado del desplegable de modelos detectados.
- Se mejoró la solución de problemas de CORS de Ollama en el sitio alojado, con indicaciones de `OLLAMA_ORIGINS` específicas para cada origen y un enlace a las preguntas frecuentes oficiales de Ollama sobre orígenes web.
- Se corrigieron bloqueos al renderizar rutas en desarrollo local causados por el paquete del resaltador Shiki usado en las rutas de SvelteKit.

### Cambiado
- Se actualizaron el onboarding y la configuración de LLM locales para usar los modelos locales detectados de Ollama y LM Studio.
- Se actualizó la documentación de configuración y solución de problemas de LLM locales.
- Se eliminó el artículo obsoleto del blog sobre LLM locales.

## [0.2.2] - 2026-01-31

### Añadido
- Obtención dinámica de modelos desde las API de los proveedores con caché (LLM y TTS)
- Desplegable de modelos con estados de carga y botón de actualizar
- Endpoint de API para obtener modelos de los proveedores de LLM y TTS
- Llamadas de API con debounce para evitar peticiones rápidas al perder el foco
- Borde rojo con animación de sacudida cuando la clave de API no es válida

### Cambiado
- Se reordenó la configuración de proveedores: Proveedor → Clave de API → Modelo (onboarding y configuración)
- Los proveedores en la nube ahora obtienen los modelos solo desde la API (sin alternativas estáticas)
- Se simplificó a 7 proveedores de LLM: OpenAI, Anthropic, Google, DeepSeek, xAI, Ollama, LM Studio
- Se simplificó a 2 proveedores de TTS: ElevenLabs, OpenAI TTS
- Se actualizó toda la documentación para reflejar la lista actual de proveedores

### Eliminado
- Se eliminaron las listas estáticas de modelos de los proveedores en la nube (los modelos se obtienen desde la API)
- Se eliminaron proveedores de LLM no probados: Player2, vLLM, Mistral AI y otros
- Se eliminaron proveedores de TTS no probados
- Se eliminó el directorio obsoleto docs/plans

### Corregido
- Se corrigió el formato del ID de modelo de Anthropic (causaba errores 404)
- La API de chat ahora maneja con elegancia los errores de los proveedores (ya no se cae el servidor)
- Condición de carrera al cambiar rápidamente de proveedor de LLM
- La clave de API de Google ahora se envía por cabecera en lugar de en la consulta de la URL (seguridad)
- El tiempo máximo de obtención de modelos (10 s) evita un indicador de carga infinito
- Los modelos en caché caducan después de 24 horas
- El estado de carga se restablece correctamente al cambiar de proveedor
- Formato del nombre de modelos de Anthropic para modelos con versión
- Las listas de modelos vacías ya no se muestran como errores
- Los enlaces de búsqueda de la documentación ahora funcionan correctamente (se quitó el sufijo .html)
- La caché de modelos se invalida cuando cambia la clave de API
- Finalización y limpieza de la interfaz de configuración de proveedores
- Los proveedores locales se marcan correctamente como añadidos al seleccionarlos
- Se resolvieron errores de TypeScript

## [0.2.1] - 2026-01-28

### Añadido
- Centro de documentación en `/docs` con renderizado de markdown mediante mdsvex
- Búsqueda con Pagefind con el atajo de teclado Cmd/Ctrl+K
- Resaltado de sintaxis con Shiki y soporte de doble tema (claro/oscuro)
- Botón para copiar al portapapeles en los bloques de código
- Navegación por migas de pan y páginas anterior/siguiente
- Guía de solución de problemas
- Documentación general de la arquitectura
- Guía de contribución (dentro de la app)
- Script de lint en package.json

### Cambiado
- Se estandarizó pnpm como gestor de paquetes
- Se actualizó toda la documentación para usar comandos de pnpm
- La versión mínima de Node.js se actualizó a 22+
- La etiqueta de versión ahora se lee directamente de package.json

## [0.2.0] - 2026-01-26

### Añadido
- Búsqueda semántica de memoria con embeddings locales (Transformers.js)
- Los datos ahora se buscan por significado, no solo por palabras clave
- Relleno automático de embeddings para los datos existentes al actualizar
- El número de versión ahora se inyecta desde package.json en tiempo de compilación

### Cambiado
- La recuperación de memoria usa similitud semántica con coincidencia de palabras clave como alternativa
- El esquema de la base de datos se actualizó a v3 (añade el campo de embedding a los datos)
- InfoModal y la exportación ahora usan la versión centralizada de package.json

## [0.1.0] - 2026-01-24

### Añadido
- Versión inicial
- Visor de avatares VRM con controles de órbita
- Globos de diálogo 3D que siguen la posición de la cabeza del modelo
- Compatibilidad con varios proveedores de LLM (7 proveedores)
- Compatibilidad con varios proveedores de TTS (2 proveedores)
- Sincronización labial guiada por audio
- Animaciones basadas en VRMA (reposo, habla, parpadeo)
- Sistema de compañera con relaciones en varios ejes
- Progresión de la relación en 8 etapas (de Desconocida a Alma gemela)
- Sistema de eventos de novela visual con decisiones
- Sistema de memoria (datos, sesiones, memoria de trabajo)
- Deterioro y recuperación del ánimo y la relación según el tiempo
- Almacenamiento local primero en IndexedDB con exportación/importación
- Sistema de temas con modo claro/oscuro
- Entrada de voz mediante la Web Speech API
