#!/bin/bash
# Stops the FAMO MySQL instance (the Node server stops with Ctrl+C in its terminal).
"$HOME/famo-runtime/mysql/bin/mysqladmin" \
  --socket="$HOME/famo-runtime/mysql.sock" -u root shutdown
