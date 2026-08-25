#!/usr/bin/env bash
# FC26 Online - one-command launcher
cd "$(dirname "$0")"
if [ ! -d node_modules ]; then
  echo "Installing dependencies (one time)..."
  npm install --omit=dev || exit 1
fi
echo ""
echo "  FC26 Online is starting..."
echo ""
IP=$(hostname -I 2>/dev/null | awk '{print $1}')
[ -z "$IP" ] && IP=$(ipconfig getifaddr en0 2>/dev/null)
echo "  You:            http://localhost:3000"
[ -n "$IP" ] && echo "  Same wifi:      http://$IP:3000   <- send this to your friend"
echo ""
node server.js
