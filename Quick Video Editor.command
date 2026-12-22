#!/bin/zsh
# Double-click to launch Quick Video Editor.
cd "$(dirname "$0")" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

PORT=5317
if lsof -nP -iTCP:$PORT -sTCP:LISTEN >/dev/null 2>&1; then
  echo "Quick Video Editor is already running, opening it…"
  open "http://localhost:$PORT"
  exit 0
fi

command -v node >/dev/null || { echo "Node.js not found. Install it from https://nodejs.org"; read -k1; exit 1; }
command -v ffmpeg >/dev/null || { echo "ffmpeg not found. Install it with: brew install ffmpeg"; read -k1; exit 1; }
[ -d node_modules ] || npm install --no-fund --no-audit || { read -k1; exit 1; }

echo "Starting Quick Video Editor… (close this window to stop it)"
npm start
