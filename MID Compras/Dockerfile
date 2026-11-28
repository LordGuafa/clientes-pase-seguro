FROM python:3.12-slim

WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

# El MID reutiliza el paquete app de Eventos y boletas y su mismo modelo SQL.
# El contexto de build es la raíz del repositorio (ver gateway/deploy/compose.yml).
COPY ["Eventos y boletas/pyproject.toml", "./eventos/pyproject.toml"]
COPY ["Eventos y boletas/app", "./eventos/app"]
COPY ["MID Compras/requirements.txt", "./mid/requirements.txt"]
RUN pip install --no-cache-dir "./eventos" "httpx>=0.28,<1"

COPY ["Eventos y boletas/app", "./app"]
COPY ["MID Compras/mid_compras", "./mid_compras"]

EXPOSE 8002
HEALTHCHECK --interval=15s --timeout=3s --start-period=15s --retries=5 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8002/health', timeout=2)"
CMD ["uvicorn", "mid_compras.main:app", "--host", "0.0.0.0", "--port", "8002"]
