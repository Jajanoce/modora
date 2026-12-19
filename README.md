> [!WARNING]
> **Aviso histórico del proyecto original Utsuwa:** Utsuwa y Juice Boxx Games no han creado, lanzado, respaldado ni autorizado ninguna criptomoneda, token, moneda, NFT ni proyecto de blockchain. Nunca lo harán. Si ves criptomonedas asociadas a Utsuwa o a The Lab, es una estafa. El repositorio original de Utsuwa es el único repositorio auténtico del proyecto Utsuwa.

**Modora es una versión modificada (fork) de [Utsuwa](https://github.com/JuiceBoxxGames/utsuwa), de Juice Boxx Games, con licencia AGPL-3.0-or-later.** Modora no está afiliada a los autores originales ni cuenta con su respaldo.

<p align="center">
  <img alt="Modora, una compañera de IA de código abierto que puedes ver y con la que puedes hablar" src="static/brand-assets/banner-light.avif" width="100%">
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/Licencia-AGPL--3.0-blue.svg" alt="Licencia: AGPL-3.0"></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-22+-green.svg" alt="Node.js 22+"></a>
  <img src="https://img.shields.io/badge/Linux-escritorio-blue.svg" alt="Linux: app de escritorio">
  <a href="CONTRIBUTING.md"><img src="https://img.shields.io/badge/PRs-bienvenidos-brightgreen.svg" alt="PRs bienvenidos"></a>
</p>

<p align="center">
  <a href="https://github.com/DasterProkio/awesome-ai-companion#visual-presence--vtuber-style-companions"><img src="https://raw.githubusercontent.com/DasterProkio/awesome-ai-companion/main/assets/featured-in-awesome-ai-companion.png" alt="Destacado en Awesome AI Companion" height="24"></a>
</p>

<p align="center">
  <img alt="Descargar Modora para Linux" src="static/brand-assets/download-buttons/linux-light.avif" width="31%">
</p>

<p align="center">
  <sub>Todavía no hay compilaciones de escritorio publicadas. Mientras tanto, puedes compilar y ejecutar la app desde el código fuente.</sub>
</p>

---

**Modora es una app de escritorio de código abierto para Linux: una compañera de IA con avatares 3D VRM y un gestor de mods (Mod Host).** Es una plataforma donde puedes tener una compañera virtual que aprende y crece contigo, con mecánicas opcionales inspiradas en los [simuladores de citas](https://es.wikipedia.org/wiki/Simulador_de_citas) japoneses. Modora prioriza la privacidad: tus datos se guardan localmente y nunca salen de tu dispositivo.

Modora se desarrolla para Linux, con **CachyOS** como plataforma principal y compatibilidad con otras distribuciones de Linux cuando no requiere esfuerzo adicional. Windows, macOS, la versión web y la versión móvil no forman parte de sus objetivos.

El proyecto original se llama Utsuwa, que en japonés significa "recipiente": un contenedor para que la IA lo habite visualmente.

<p align="center">
  <img alt="La app Modora: una compañera 3D VRM con chat, estado de ánimo y voz" src="static/marketing/companion-light.webp" width="100%">
</p>

## Características

- **Visor de modelos VRM**: carga y muestra modelos de avatares 3D VRM con controles de órbita, encuadre automático de la cámara para cada modelo y ajustes de cámara en vivo (zoom, altura, desplazamiento horizontal y campo de visión)
- **Herramientas de desarrollo**: prueba expresiones faciales y animaciones VRM, o sube un archivo `.vrm` temporal para una vista previa que no se guarda y se revierte al salir de la página
- **Modo foto**: dale una pose de la biblioteca de poses, elige su expresión, escoge un fondo, añade un filtro de color, viñeta o marco, coloca stickers que puedes arrastrar sobre la foto y captura en alta resolución con un disparo rápido o con temporizador. El seguimiento de cabeza mantiene sus ojos en tu cámara mientras sostiene la pose
- **Reacciones al tacto**: tócala y reacciona con una expresión y una ondulación física en el pelo y la ropa. Las reacciones dependen de dónde la toques y de cuánta cercanía haya entre ustedes
- **Expresiones según el ánimo**: su rostro sigue su estado de ánimo registrado, desde una sonrisa suave cuando está contenta hasta un ceño fruncido cuando está frustrada, según la intensidad con que lo siente, y puede mostrar una reacción breve cuando el momento lo pide, como sonreír cuando se lo pides. Se activa en Configuración > Pantalla
- **Biblioteca de animaciones**: sube tus propios movimientos `.vrma`, descríbelos y deja que los use. Puede hacer un gesto por respuesta cuando encaja, y los gestos incluidos vienen descritos de fábrica. Elige qué movimientos de reposo alterna y dale un movimiento de "pensando" para la espera antes de una respuesta
- **Fondos de escena**: cambia el fondo detrás de ella por degradados pastel o patrones simpáticos (puntos, corazones, destellos, rayas, cuadros vichy), o sube tu propia imagen, directamente desde el panel de controles; tu elección se conserva
- **Intensidad de la física**: un control deslizante de movimiento, de Sutil a Vivo, regula cuánto responden su pelo y su ropa al movimiento, respetando el ajuste propio de cada modelo
- **Interfaz centrada en el modelo**: modelo 3D a pantalla completa con controles superpuestos discretos
- **Globos de diálogo 3D**: las respuestas del chat aparecen como globos que siguen la cabeza del modelo en el espacio 3D y se revelan palabra por palabra a una velocidad configurable
- **Ventana de chat**: un panel acoplado con el historial de la conversación, copia de mensajes y un campo de escritura. Permanece abierto en el modo Ventana de chat, junto al avatar en pantallas anchas. La escena completa continúa detrás del panel. Elige Inmersivo para la barra de escritura independiente en Configuración > Pantalla
- **Mantener la pantalla encendida**: actívalo en Configuración > Pantalla para que la pantalla no se apague mientras Modora está visible. El indicador muestra el estado real del bloqueo; los webviews que no lo admiten muestran claramente que no está disponible
- **Estado de pensamiento**: una etiqueta con brillo narra lo que realmente está haciendo (Recordando, Mirando tu foto, Pensando), con un retraso configurable y un suave aviso sonoro opcional
- **Interfaz de chat**: barra de escritura flotante (alineada a la izquierda, al centro o a la derecha) con respuestas en streaming
- **Entrada de voz**: voz a texto mediante un servidor Whisper local (Speaches, faster-whisper-server, whisper.cpp), Groq (Whisper) u OpenAI (Whisper), con visualización del audio en tiempo real
- **Muéstrale fotos**: muéstrale una imagen a tu compañera con el botón de adjuntar (clip) de la barra de chat o arrastrándola y soltándola. Los modelos con visión (GPT-4o, Claude, Gemini o locales como LLaVA) realmente la ven y pueden recordar el momento, y las fotos que conservas quedan en un tablero tipo álbum de recortes. Las imágenes permanecen en tu dispositivo y solo llegan a modelos con visión. Un modelo de chat que solo entiende texto también puede reaccionar a las fotos mediante un modelo de visión independiente opcional (en la nube o local) que las describe
- **Integración con LLM**: compatibilidad con 8 proveedores de LLM: OpenAI, Anthropic, Google, xAI, DeepSeek, Ollama, LM Studio y cualquier endpoint compatible con OpenAI (OpenRouter, Together, vLLM, ...)
- **Detección de modelos locales**: Ollama y LM Studio detectan directamente los modelos locales instalados en tu dispositivo
- **Herramientas MCP**: conecta servidores Model Context Protocol, como la integración MCP oficial de Home Assistant o la búsqueda web mediante SearXNG, y deja que la compañera use sus herramientas durante el chat. Transportes HTTP/stdio por servidor y autenticación con token bearer (consulta [Servidores MCP](https://docs.modora.dev/guides/mcp))
- **Texto a voz**: compatibilidad con ElevenLabs, OpenAI TTS y Fish Audio, voces locales mediante cualquier servidor compatible con OpenAI (Kokoro-FastAPI, openedai-speech) y OmniVoice local. OmniVoice transmite en streaming: el habla empieza mientras el modelo aún está escribiendo, y las palabras extranjeras pueden pronunciarse, palabra por palabra, en su propio idioma y con su propia voz. Con OmniVoice + Voz alternativa, el modelo controla su respuesta hablada mediante llamadas nativas a las herramientas `speak_segment` / `pause_segment` / `gesture_segment` (cuando las llamadas a herramientas están activadas); de lo contrario, se usa la sintaxis en línea documentada `speak()` / `pause()` / `gesture()`
- **Opción totalmente local**: ejecuta todo el sistema sin conexión: LLM local (Ollama/LM Studio), TTS local y STT local con Whisper, de modo que nada sale de tu dispositivo
- **Sincronización labial**: animación de la boca guiada por el audio y sincronizada con la reproducción de TTS, con un control deslizante de movimiento de la boca en Configuración > Pantalla para modelos cuya boca se abre demasiado o muy poco
- **Animaciones**: animaciones de reposo y de habla basadas en VRMA, con parpadeo automático
- **Personalización del personaje**: personaliza el nombre y la personalidad de tu compañera, o reemplaza el encuadre del prompt de sistema incluido por el tuyo. Las macros `{{char}}` y `{{user}}` funcionan en ambos
- **Tareas y temporizadores del avatar**: tu compañera puede programar recordatorios para sí misma, por ejemplo, para volver a hablar contigo más tarde. Los temporizadores que se activaron o se perdieron aparecen en el desplegable de recordatorios (icono de campana), para que veas qué pasó y los descartes. Los recordatorios persisten entre reinicios y se mantienen sincronizados entre la app principal y el overlay de escritorio
- **Sistema de compañera**: seguimiento de la relación en varios ejes, con estado de ánimo, eventos y memoria semántica
- **Memoria semántica**: búsqueda de recuerdos con IA local mediante Transformers.js; encuentra recuerdos por su significado, no solo por palabras clave
- **Inspector de memoria**: consulta, busca, añade y elimina datos en Configuración > Memoria. Revisa los turnos guardados, los resúmenes de sesión, el estado del personaje y ejemplos de análisis de respuestas sin cambiar el comportamiento del motor
- **Grafo de memoria**: visualización interactiva que muestra cómo se conectan los recuerdos semánticamente
- **Exportar/importar datos**: descarga tus datos como archivo de guardado y restáuralos cuando quieras
- **Temas**: modo claro y oscuro, con detección de la preferencia del sistema
- **Mod Host**: gestor de mods integrado para instalar, configurar y administrar mods de Modora, incluidos mods de proceso en Linux
- **App de escritorio** *(beta)*: aplicación nativa de escritorio para Linux con modo overlay transparente, para que tu compañera flote en tu escritorio

### Almacenamiento local primero

Todos tus datos se guardan localmente en tu dispositivo usando IndexedDB:
- No hace falta configurar ninguna base de datos
- Funciona sin conexión después de la carga inicial
- Exporta e importa archivos de guardado para respaldar o transferir tus datos
- Configuración > Datos para gestionar tus archivos de guardado

### Sistema de compañera

Construye una relación significativa con tu compañera de IA mediante un sistema de progresión inspirado en los simuladores de citas:

- **Relaciones en varios ejes**: registra por separado el afecto, la confianza, la intimidad, la comodidad y el respeto
- **8 etapas de relación**: avanza de Desconocida → Conocida → Amiga → Amiga cercana → Interés romántico → Citas → Comprometida → Alma gemela
- **Estado de ánimo dinámico**: emociones en tiempo real con registro de causas (ella recuerda *por qué* se siente de cierta manera)
- **Eventos de novela visual**: momentos clave, escenas románticas y decisiones que importan, con diálogos personalizados y respuestas ramificadas. Con un proveedor de chat configurado, ella misma escribe cada escena a partir de lo que han compartido, en el idioma en que tú escribes; las escenas incluidas sirven como alternativa
- **Memoria semántica**: los datos se indexan con embeddings vectoriales para recuperarlos por significado: "actividades al aire libre" encuentra recuerdos sobre senderismo. Se ejecuta localmente con Transformers.js, sin llamadas a API
- **Progresión natural**: sistema híbrido que combina heurísticas de la app y sugerencias del LLM para un crecimiento creíble de la relación
- **Conciencia del tiempo**: tu compañera nota cuando has estado ausente y reacciona en consecuencia
- **Tareas programadas**: la compañera puede ponerse temporizadores o recordatorios. Los temporizadores que se activaron mientras la app estaba cerrada se marcan como perdidos y se muestran en el desplegable de recordatorios para que los revises y los descartes. La lista sobrevive a un reinicio y se mantiene sincronizada entre la app principal y las ventanas de overlay

Consulta la [arquitectura del sistema de compañera](https://docs.modora.dev/technology/companion-system) para ver todos los detalles.

### Aplicación de escritorio (beta)

Una aplicación nativa de escritorio creada con Tauri para Linux, que incluye:

- **Modo overlay**: tu compañera flota en tu escritorio con fondo transparente
- **Siempre encima**: el overlay permanece visible sobre todas las demás ventanas
- **Posición arrastrable**: haz clic y arrastra al personaje para reubicarlo en cualquier parte de la pantalla, o bloquéala en su sitio
- **Overlay redimensionable**: pasa el cursor para mostrar un marco suave y arrastra la pestaña de la esquina para cambiar el tamaño; tu tamaño se recuerda
- **Cámara del overlay**: un perfil de cámara independiente (zoom, altura, campo de visión) que se ajusta por separado de la app principal
- **Chat flotante**: campo de chat expandible que aparece al hacer clic en el icono de chat, con las respuestas en un globo acoplado y legible
- **Cambio de ventana**: cambia sin problemas entre la app completa y el modo overlay
- **Atajos globales**: pulsar para hablar, mostrar u ocultar el overlay y enfocar el chat con atajos de teclado

## Proveedores compatibles

### Proveedores de LLM (8)

Modora es compatible con LLM populares en la nube y locales. Para endpoints que usan la API de OpenAI (OpenRouter, Together, vLLM, LiteLLM, etc.), usa el proveedor **Compatible con OpenAI**:
- Define la **URL base** como la raíz del endpoint (p. ej., `https://api.openai.com/v1/`).
- La **clave de API** es opcional; déjala vacía para servidores locales que no la requieren.
- Escribe un modelo manualmente u obtén los modelos disponibles después de indicar una URL base.
- Los **parámetros avanzados** (temperatura, top-p, máximo de tokens, penalizaciones de presencia y frecuencia) se envían al endpoint cuando están definidos.

| Categoría | Proveedores |
|----------|-----------|
| **Nube** | OpenAI, Anthropic, Google Gemini, DeepSeek, xAI (Grok) |
| **Local** | Ollama, LM Studio |
| **Compatible con OpenAI** | OpenRouter, Together, vLLM, LiteLLM, etc. |

#### Ventana de contexto y presupuesto de memoria

El ajuste **Ventana de contexto** está disponible para todos los proveedores de LLM. Cuando está activado, le indica a Modora cuántos tokens puede procesar el modelo seleccionado. Entonces la app:
- Recupera de la memoria de trabajo la cantidad correspondiente de turnos recientes de la conversación.
- Ajusta la cantidad de memoria inyectada (turnos recientes de la conversación y datos relevantes) al tamaño de la ventana.
- Recorta el historial de chat más antiguo antes de enviarlo, conservando siempre el prompt de sistema y el mensaje más reciente del usuario.

Si el ajuste queda desactivado, Modora mantiene los valores históricos por defecto (10 turnos recuperados, 6 turnos inyectados, 5 datos) y no recorta el historial. Esto es útil cuando quieres que el proveedor gestione su propio contexto.

### Proveedores de TTS (5)

| Categoría | Proveedores |
|----------|-----------|
| **Nube** | ElevenLabs, OpenAI TTS, Fish Audio |
| **Local** | TTS local (Kokoro-FastAPI, openedai-speech, cualquier servidor compatible con OpenAI), OmniVoice |

OmniVoice es una opción de texto a voz totalmente local que se ejecuta en tu propia GPU o CPU. Admite tanto voces sintéticas incluidas como clones de voz personalizados, cubre muchos idiomas y puede alternar entre dos voces **palabra por palabra**: cuando estás aprendiendo un idioma, las palabras y frases extranjeras se pronuncian en su propio idioma y dialecto (con una segunda voz opcional), mientras que la explicación que las rodea se mantiene en la voz principal. El habla empieza mientras el modelo aún está escribiendo: las oraciones completas se sintetizan en cuanto llegan. Consulta la [configuración de OmniVoice](https://docs.modora.dev/guides/omnivoice) para ver las instrucciones de instalación.

Con OmniVoice y la **Voz alternativa** activadas, la capa de voz exige llamadas nativas a herramientas: el modelo entrega su respuesta hablada como llamadas a la herramienta `speak_segment` (además de `pause_segment` para pausas silenciosas y `gesture_segment` para pequeños gestos). Estas llamadas llegan completas, así que los límites de los fragmentos del streaming no pueden partirlas. Las llamadas a herramientas están **activadas por defecto** y se pueden desactivar en la configuración de voz; cuando están desactivadas (o el proveedor no las admite), el modelo usa en su lugar la sintaxis en línea `speak()` / `pause()` / `gesture()`. Esa vía en línea sigue siendo la alternativa documentada y su salida se sanea de forma defensiva.

El cambio de idioma tiene dos capas. El modelo declara el idioma de cada segmento mediante `speak_segment`; luego, el orquestador de voz valida y divide cada segmento según el par de idiomas de la sesión usando el detector de idiomas integrado ([eld](https://www.npmjs.com/package/eld)), que se limita exactamente al idioma principal y al alternativo. Además, las oraciones mixtas se dividen en tramos por idioma (tomando como referencia artículos, palabras funcionales, diacríticos y terminaciones de infinitivo) para que ambas partes conserven su propia voz. Se puede seleccionar cualquier idioma secundario que ofrezca el proxy, pero las tablas de señales están desarrolladas para alemán, inglés y español en todas las direcciones de cada par; los demás idiomas recurren solo a la detección del segmento completo.

### Proveedores de STT (4)

| Categoría | Proveedores |
|----------|-----------|
| **Local** | STT local (Speaches, faster-whisper-server, whisper.cpp, cualquier servidor compatible con OpenAI `/v1/audio/transcriptions`) |
| **Nube** | Groq (Whisper), OpenAI (Whisper) |

La entrada de voz se usa con el botón del micrófono de la barra de chat. La selección es automática por prioridad: primero un servidor Whisper local configurado, luego Groq y después OpenAI. Consulta la [configuración de STT local](https://docs.modora.dev/guides/local-stt-setup) para ejecutar un servidor Whisper local.

## Primeros pasos

> [!NOTE]
> Modora está en una etapa muy temprana de desarrollo. Si usas la app, **guarda tus datos con frecuencia**. Las primeras versiones pueden no tener estados de guardado compatibles con versiones anteriores y podrían requerir reformateo manual.

### Descargar la app de escritorio

Todavía no hay compilaciones de escritorio publicadas. La app de escritorio se puede compilar y ejecutar desde el código fuente; consulta [Ejecutar la app de escritorio (beta)](#ejecutar-la-app-de-escritorio-beta).

### Compilar desde el código fuente

Si quieres compilar o ejecutar Modora localmente:

#### Requisitos previos

- Linux (CachyOS como distribución principal)
- Node.js 22+
- pnpm (recomendado) o npm
- El [toolchain de Rust](https://rustup.rs/) y las dependencias de sistema de Tauri para Linux (WebKitGTK y GTK)

#### Instalación

> [!NOTE]
> El código fuente de Modora está en el [repositorio de Modora](https://github.com/Jajanoce/modora), que por ahora es privado (solo accesible para personas con acceso). Si tienes acceso, clónalo y ejecuta los siguientes comandos desde la raíz del repositorio.

```bash
# Instalar dependencias
pnpm install

# Ejecutar la app de escritorio en modo desarrollo
pnpm tauri dev
```

#### Ejecutar la app de escritorio (beta)

Para ejecutar la app de escritorio desde el código fuente, necesitarás el [toolchain de Rust](https://rustup.rs/) además de Node.js y pnpm:

```bash
# Instalar Rust (si aún no está instalado)
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh

# Ejecutar la app de escritorio
pnpm tauri dev
```

Para generar los paquetes de escritorio:

```bash
pnpm tauri build
```

#### Configuración

1. Haz clic en **Configuración** (icono de engranaje) en la barra lateral
2. Ve a **Configuración > Modelo LLM** para configurar tu proveedor de chat:
   - Activa el chat (LLM)
   - Selecciona un proveedor en la nube e introduce tu clave de API
   - O selecciona un servidor local como Ollama o LM Studio y elige un modelo instalado del desplegable de modelos detectados
   - Opcional: activa **Ventana de contexto** para ajustar la inyección de memoria y el recorte del historial al límite de tokens de tu modelo
3. Configura el texto a voz en **Configuración > TTS** (opcional):
   - Selecciona un proveedor de TTS
   - Introduce tu clave de API
   - Configura los ajustes de voz
    - Para **OmniVoice**, diseña una voz sintética (género, edad, tono, acento), escúchala, regenera el perfil persistente o clona una voz nueva a partir de una muestra de audio corta. Opcionalmente, activa la **Voz alternativa** para que las palabras extranjeras se pronuncien en su propio idioma con una segunda voz. El modelo declara los cambios de idioma por segmento, y luego el detector integrado los valida por oración e incluso dentro de una misma oración (frases citadas en español o inglés, acentos, patrones de palabras característicos), de modo que cada parte conserva su propia voz
4. Configura la entrada de voz en **Configuración > STT** (opcional):
   - Introduce tu clave de API de Groq u OpenAI, o define la URL de un servidor Whisper local

Todas las claves de API se guardan localmente en tu dispositivo y nunca se envían a ningún servidor salvo a los proveedores de API correspondientes.

#### Cargar un modelo VRM

1. Ve a **Configuración > Personaje** y busca la galería de **Avatar**
2. Elige uno de los modelos incluidos o haz clic en **Añadir personalizado** para subir tu propio archivo `.vrm`

#### Gestión de datos

Los datos de tu compañera se guardan localmente en tu dispositivo. Para respaldar o transferir tus datos:

1. Ve a **Configuración > Datos**
2. Haz clic en **Exportar guardado** para descargar un archivo JSON con todos tus datos
3. Para restaurar, haz clic en **Importar guardado** y selecciona tu archivo de guardado
4. Elige **Reemplazar** (borrar y restaurar) o **Combinar** (añadir a lo existente)

## Estructura del proyecto

```
modora/
├── src/
│   ├── lib/
│   │   ├── ai/             # Análisis de respuestas del LLM y construcción de prompts
│   │   ├── assets/         # Recursos estáticos
│   │   ├── components/     # Componentes de Svelte
│   │   ├── config/         # Configuración de la app y la documentación
│   │   ├── data/           # Definiciones de eventos y datos estáticos
│   │   ├── db/             # Base de datos IndexedDB (Dexie)
│   │   ├── engine/         # Motor de la compañera (estado, memoria, eventos)
│   │   ├── services/       # Servicios de LLM, TTS, STT y almacenamiento
│   │   ├── stores/         # Stores de Svelte 5 (gestión de estado)
│   │   ├── styles/         # CSS compartido (prose, etc.)
│   │   ├── types/          # Tipos de TypeScript
│   │   └── utils/          # Funciones de utilidad
│   ├── content/
│   │   └── docs/           # Contenido markdown de la documentación
│   └── routes/
│       ├── app/            # Rutas principales de la aplicación
│       ├── api/            # Rutas de API
│       ├── docs/           # Rutas de la documentación
│       └── overlay/        # Ruta del overlay de escritorio
├── src-tauri/               # App de escritorio Tauri (Rust), incluido el Mod Host
├── static/
│   └── models/             # Modelos VRM incluidos
├── tools/                   # Herramientas auxiliares e integraciones opcionales
│   └── omnivoice/          # Proxy local de TTS para OmniVoice
└── package.json
```

## Scripts

```bash
pnpm dev          # Iniciar el servidor de desarrollo del frontend
pnpm test         # Ejecutar la suite de pruebas (node --test)
pnpm test:browser # Pruebas de navegador con Playwright (tests/browser)
pnpm build        # Compilar el frontend para producción
pnpm preview      # Previsualizar la compilación de producción
pnpm lint         # Comprobar los tipos del proyecto (svelte-check)
pnpm check        # Igual que lint (alias)
pnpm check:watch  # Comprobar tipos en modo observación
pnpm tauri dev    # Ejecutar la app de escritorio en modo desarrollo
pnpm tauri build  # Compilar los paquetes de la app de escritorio
```

## Hoja de ruta

### Completado

- [x] Carga y visualización de modelos VRM con controles de órbita
- [x] Globos de diálogo 3D que siguen la posición de la cabeza del modelo
- [x] Compatibilidad con varios proveedores de LLM (8 proveedores)
- [x] Compatibilidad con varios proveedores de TTS (5 proveedores)
- [x] Sincronización labial guiada por audio
- [x] Animaciones basadas en VRMA (reposo, habla, parpadeo)
- [x] Sistema de compañera con relaciones en varios ejes
- [x] Progresión de la relación en 8 etapas (Desconocida → Alma gemela)
- [x] Sistema de eventos de novela visual con decisiones
- [x] Sistema de memoria semántica con embeddings locales (Transformers.js)
- [x] Deterioro y recuperación del ánimo y la relación según el tiempo
- [x] Almacenamiento local primero en IndexedDB con exportación/importación
- [x] Sistema de temas con modo claro/oscuro
- [x] Entrada de voz mediante servidor Whisper local, Groq y OpenAI (Whisper)
- [x] Aplicación de escritorio con modo overlay transparente en Linux
- [x] Actualizaciones automáticas dentro de la app de escritorio
- [x] Mostrar imágenes a la compañera (visión multimodal) con un tablero de fotos de recuerdo
- [x] Endpoint de LLM personalizado compatible con OpenAI (OpenRouter, Together, Mistral, vLLM, LiteLLM, ...)
- [x] Ajustes de cámara en vivo (zoom, altura, desplazamiento horizontal, campo de visión) con perfiles por overlay
- [x] Control de la ventana de contexto con ajuste de memoria y recorte del historial
- [x] Recordatorios y temporizadores con un desplegable de alarmas, compatible con varias ventanas
- [x] Modo foto: poses, expresiones, fondos, filtros, marcos, stickers, seguimiento de cabeza, captura en alta resolución
- [x] Reacciones al tacto según la etapa de la relación
- [x] Fondos de escena persistentes (degradados pastel, patrones y tu propia imagen)
- [x] Control deslizante de intensidad de la física spring-bone
- [x] Control deslizante de movimiento de la boca para avatares personalizados
- [x] OmniVoice TTS local: compatibilidad con un proxy OmniVoice autoalojado para texto a voz local
- [x] Llamadas a herramientas MCP: conecta servidores Model Context Protocol y deja que la compañera use sus herramientas durante el chat, con interruptores por servidor
- [x] Diseños de chat: elige un compositor inmersivo o una ventana de conversación acoplada, con las estadísticas del personaje disponibles desde cualquiera de los dos
- [x] Expresiones según el ánimo y reacciones breves a petición
- [x] Biblioteca de animaciones con subida de VRMA personalizados, conjunto de movimientos de reposo y movimiento de "pensando"
- [x] Momentos de eventos personalizados escritos a partir de recuerdos compartidos
- [x] Mod Host: gestor de mods integrado en la app de escritorio

### En curso / planificado

- [ ] **Subida de archivos y videos**: añadir soporte para adjuntar archivos y videos en flujos multimodales con LLM y proveedores que puedan usar contexto más rico (el soporte de imágenes ya está disponible)
- [ ] **Soporte de Live2D**: alternativa a VRM para avatares animados en 2D
- [ ] **Modo de voz manos libres**: conversación full duplex: habla con naturalidad y ella responde, sin pulsar para hablar, con detección de actividad de voz

## Contribuir

¡Las contribuciones son bienvenidas! Lee nuestra [guía de contribución](CONTRIBUTING.md) para saber cómo enviar pull requests, reportar problemas y contribuir al proyecto.

## Seguridad

Para obtener información sobre consideraciones de seguridad y cómo reportar vulnerabilidades, consulta nuestra [política de seguridad](SECURITY.md).

## Agradecimientos

Modora se apoya en estos excelentes proyectos:

### Inspiración

- **[Amica](https://github.com/semperai/amica)**: compañera de IA de código abierto con soporte VRM y expresiones emocionales.
- **[Riko Project](https://github.com/rayenfeng/riko_project)**, de [JustRyan](https://www.youtube.com/@JustRayen): proyecto de waifu con IA que muestra interacciones con avatares VRM.

### Tecnologías principales

- **[@pixiv/three-vrm](https://github.com/pixiv/three-vrm)**: carga y renderizado de modelos VRM para Three.js
- **[xsAI](https://github.com/moeru-ai/xsai)**: `@xsai/stream-text` transmite en streaming las respuestas de LLM en la nube
- **[Three.js](https://github.com/mrdoob/three.js)**: motor de gráficos 3D
- **[Threlte](https://github.com/threlte/threlte)**: componentes de Svelte para Three.js
- **[SvelteKit](https://github.com/sveltejs/kit)**: framework de aplicaciones web
- **[Tauri](https://github.com/tauri-apps/tauri)**: framework de aplicaciones de escritorio
- **[Tailwind CSS](https://github.com/tailwindlabs/tailwindcss)**: framework CSS orientado a utilidades
- **[Transformers.js](https://github.com/huggingface/transformers.js)**: ML en el navegador para los embeddings de la memoria semántica

### Interfaz y datos

- **[bits-ui](https://github.com/huntabyte/bits-ui)**: componentes de interfaz headless para Svelte
- **[Dexie.js](https://github.com/dexie/Dexie.js)**: envoltorio de IndexedDB para el almacenamiento local
- **[force-graph](https://github.com/vasturiano/force-graph)**: visualización de grafos dirigidos por fuerzas para el grafo de memoria
- **[simple-icons](https://github.com/simple-icons/simple-icons)**: iconos SVG para los logotipos de los proveedores

## Licencia

Modora tiene licencia [GNU AGPL-3.0-or-later](LICENSE). En términos sencillos: puedes usarla, modificarla, alojarla por tu cuenta y redistribuirla libremente, y si ofreces una versión modificada a otras personas, incluso a través de una red, debes compartir tus cambios bajo la misma licencia.

Las versiones hasta la 0.12.0 inclusive se publicaron bajo la licencia MIT y siguen estándolo. El código aportado bajo MIT se conserva con su atribución intacta.
