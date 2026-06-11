#!/bin/bash
# ─────────────────────────────────────────────
# Audio Innovation Library — Start Script
# Launches the server with auth + Cloudflare tunnel
# ─────────────────────────────────────────────

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
PASSWORD="${APP_PASSWORD:-studioresonate}"
PORT="${PORT:-3000}"

cleanup() {
  echo ""
  echo "Shutting down..."
  kill $SERVER_PID 2>/dev/null
  kill $TUNNEL_PID 2>/dev/null
  exit 0
}
trap cleanup INT TERM

# Start the server
echo "Starting server on port $PORT (password: $PASSWORD)..."
cd "$APP_DIR"
APP_PASSWORD="$PASSWORD" PORT="$PORT" node server.js &
SERVER_PID=$!
sleep 2

# Verify server is up
if ! kill -0 $SERVER_PID 2>/dev/null; then
  echo "Server failed to start."
  exit 1
fi
echo "Server running (PID $SERVER_PID)"

# Start Cloudflare tunnel
echo "Starting Cloudflare tunnel..."
cloudflared tunnel --url "http://localhost:$PORT" &
TUNNEL_PID=$!
sleep 5

echo ""
echo "═══════════════════════════════════════════════"
echo "  Audio Innovation Library is live!"
echo "  Password: $PASSWORD"
echo "  Local:    http://localhost:$PORT"
echo "  (Check above for your trycloudflare.com URL)"
echo "  Press Ctrl+C to stop everything"
echo "═══════════════════════════════════════════════"
echo ""

wait
