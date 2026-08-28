FROM ghcr.io/astral-sh/uv:python3.12-bookworm-slim

WORKDIR /app

COPY . user_agent/
WORKDIR /app/user_agent

RUN if [ -f requirements.txt ]; then \
        uv pip install --system --prerelease=allow -r requirements.txt; \
    else \
        echo "No requirements.txt found"; \
    fi

EXPOSE 8088

# Foundry-managed container entry: serves the Responses protocol (model/tool
# calls) plus the AG-UI event stream on POST /invocations.
CMD ["python", "app_hosted.py"]