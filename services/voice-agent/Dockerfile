# The voice bot for real phone calls (Exotel). Build from services/voice-agent:
#   docker build -t jest-voicebot .
# Runs agent.exotel against the real CRM; see deploy/README.md.
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 \
    HOST=0.0.0.0 PORT=8095

RUN useradd --create-home --uid 10001 voicebot
WORKDIR /app
COPY requirements.txt .
RUN pip install -r requirements.txt
COPY agent ./agent
RUN mkdir -p /app/results && chown voicebot:voicebot /app/results

USER voicebot
EXPOSE 8095
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8095/health', timeout=4).status == 200 else 1)"
CMD ["python", "-m", "agent.exotel", "--real-crm"]
