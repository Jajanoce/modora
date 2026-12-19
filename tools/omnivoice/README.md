# Proxy de OmniVoice

Este directorio contiene un proxy FastAPI mínimo, compatible con OpenAI, para el modelo local de texto a voz [OmniVoice](https://github.com/k2-fsa/OmniVoice).

Para ver las instrucciones de instalación, los detalles de conexión y la solución de problemas, consulta la [guía de configuración de OmniVoice](../../src/content/docs/guides/omnivoice.md).

## Archivos

- `omnivoice-proxy.py`: servidor FastAPI que expone `/v1/audio/speech`, `/v1/models`, `/v1/voices` y `/health`.
- `Dockerfile` / `docker-compose.yaml`: configuración de contenedor para ejecutar el proxy con Docker (GPU NVIDIA).
- `docker-compose.cpu.yaml`: variante solo para CPU, para máquinas sin GPU o sin `nvidia-container-toolkit`.
- `requirements.txt`: dependencias de Python para ejecutar el proxy fuera de Docker.
- `test-omnivoice.py`: prueba de integración que comprueba los endpoints y sintetiza un clip corto.
