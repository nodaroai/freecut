#!/bin/sh
# Checks the settings the site's server reads before it starts, so a value of
# the wrong shape stops the start instead of serving a policy it was not meant
# to. Run by the image before the server (Dockerfile).
set -eu

origins="${FREECUT_MEDIA_ORIGINS:-}"
framed="${FREECUT_FRAMED_CONNECT:-}"

# Exact https origins, separated by single spaces: a host and an optional port, nothing after.
origin='https://[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?'
if [ -n "$origins" ] && ! printf '%s' "$origins" | grep -Eqx "${origin}( ${origin})*"; then
  echo "FREECUT_MEDIA_ORIGINS must be exact https origins separated by spaces" >&2
  exit 1
fi
# A newline is never part of a value: grep reads a value line by line.
case "$origins" in
  *"
"*)
    echo "FREECUT_MEDIA_ORIGINS must be one line" >&2
    exit 1
    ;;
esac

case "$framed" in
  "" | report | enforce) ;;
  *)
    echo "FREECUT_FRAMED_CONNECT must be report or enforce" >&2
    exit 1
    ;;
esac

# Enforced connections without the media origins would fetch no parent media.
if [ "$framed" = enforce ] && [ -z "$origins" ]; then
  echo "FREECUT_FRAMED_CONNECT=enforce needs FREECUT_MEDIA_ORIGINS" >&2
  exit 1
fi
