#!/bin/bash
# usage: get-cert-expiry.sh [certificate file]
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CERT="${1:-$SCRIPT_DIR/bobik-cert.pem}"

DATE=`openssl x509 -in "$CERT" -noout -dates | grep notAfter | awk '{sub(/^notAfter=/, ""); print}'`

OS=$(uname)

if [[ "$OS" == "Linux" ]]; then
   	OUTPUT=`date -d "$DATE" '+%Y-%m-%d %H:%M:%S %z'`
elif [[ "$OS" == "Darwin" ]]; then
    OUTPUT=`date -j -f "%b %d %H:%M:%S %Y %Z" "$DATE" "+%Y-%m-%d %H:%M:%S %z"`
else
    OUTPUT=""
fi

echo $OUTPUT
