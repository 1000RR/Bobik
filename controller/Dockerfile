# Python and tools only. The code is mounted, see ../docker-compose.yaml
FROM python:3.13-slim-trixie

# openssl: certificate expiry date. The rest: sound and the Denon scripts
RUN apt-get update \
    && apt-get install -y --no-install-recommends alsa-utils curl libxml2-utils mpg123 openssl wget \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir --root-user-action=ignore -r requirements.txt

ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 \
    BOBIK_BEHIND_PROXY=1 BOBIK_CONFIG_DIR=/config BOBIK_STATE_DIR=/state

# asks the alarm itself, so this also fails if only the web server still works
HEALTHCHECK --interval=30s --timeout=8s --start-period=30s --retries=3 \
    CMD ["curl", "-fsS", "-o", "/dev/null", "http://127.0.0.1:8080/status"]

CMD ["python", "server.py"]
