#!/bin/sh
# Regenerate config.js from environment variables at container start so the
# backend endpoint and auth settings can change without rebuilding the image.
set -e

CONFIG_FILE=/usr/share/nginx/html/config.js

cat > "$CONFIG_FILE" <<EOF
window.RUNTIME_CONFIG = {
  AGUI_URL: "${AGUI_URL:-}",
  AUTH_ENABLED: "${AUTH_ENABLED:-}",
  AUTH_CLIENT_ID: "${AUTH_CLIENT_ID:-}",
  AUTH_AUTHORITY: "${AUTH_AUTHORITY:-}",
  AUTH_SCOPE: "${AUTH_SCOPE:-}",
};
EOF

echo "Injected AGUI_URL=${AGUI_URL:-<empty>} AUTH_ENABLED=${AUTH_ENABLED:-<empty>} into $CONFIG_FILE"
