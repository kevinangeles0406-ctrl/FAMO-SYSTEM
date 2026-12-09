#!/bin/bash
# FAMO Inventory & Borrowing System — one-click starter for macOS.
# Starts the local MySQL instance (if not running), then the Node server.
# Double-click this file in Finder, or run:  ./start.command

RUNTIME="$HOME/famo-runtime"
MYSQL_SOCK="$RUNTIME/mysql.sock"
cd "$(dirname "$0")"

# --- start MySQL if it isn't already running ---
if ! "$RUNTIME/mysql/bin/mysqladmin" --socket="$MYSQL_SOCK" -u root ping >/dev/null 2>&1; then
  echo "Starting MySQL..."
  "$RUNTIME/mysql/bin/mysqld" \
    --datadir="$RUNTIME/mysql-data" \
    --socket="$MYSQL_SOCK" \
    --port=3306 --mysqlx=OFF \
    --user="$(whoami)" \
    >/tmp/famo-mysqld.log 2>&1 &
  for i in $(seq 1 30); do
    "$RUNTIME/mysql/bin/mysqladmin" --socket="$MYSQL_SOCK" -u root ping >/dev/null 2>&1 && break
    sleep 1
  done
fi

# --- start the app ---
export PATH="$RUNTIME/node/bin:$PATH"
echo "FAMO app -> http://localhost:3000"
exec node server/index.js
