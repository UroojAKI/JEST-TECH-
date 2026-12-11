#!/bin/sh
# Writes the Asterisk configuration from /config, then runs Asterisk in the foreground.
set -eu
if ! printf '%s' "${SOFTPHONE_PASSWORD:-}" | grep -Eq '^[A-Za-z0-9]{16,}$'; then
  echo "Set SOFTPHONE_PASSWORD (16+ letters and digits) in asterisk/.env" >&2
  exit 1
fi
sed "s|@SOFTPHONE_PASSWORD@|$SOFTPHONE_PASSWORD|" /config/pjsip.conf.template > /etc/asterisk/pjsip.conf
if [ -n "${EXTERNAL_IP:-}" ]; then
  printf 'external_media_address=%s\nexternal_signaling_address=%s\n' "$EXTERNAL_IP" "$EXTERNAL_IP" \
    >> /etc/asterisk/pjsip.conf
fi
cp /config/extensions.conf /config/rtp.conf /config/modules.conf /etc/asterisk/
exec asterisk -f -vvv
