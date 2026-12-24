#!/bin/sh
# Kept for old instructions: fetches only aria2 into .tools/aria2. See fetch-tools.sh.
exec "$(dirname "$0")/fetch-tools.sh" aria2
