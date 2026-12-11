# The agent's Python sandbox (run_python, lib/agent/sandbox.ts). Runs code
# the model writes, so it's locked down in docker-compose.yml: no internet,
# read-only filesystem, no capabilities, limited memory and processes.
FROM python:3.12-slim
RUN pip install --no-cache-dir numpy pandas matplotlib scipy \
 && useradd --create-home --uid 10001 sandbox
COPY server.py /srv/server.py
USER sandbox
WORKDIR /tmp
EXPOSE 8000
CMD ["python", "-I", "/srv/server.py"]
