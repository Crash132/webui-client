#!/bin/bash
# Makes a certificate that only the GitHub machine running this trusts, so that signing and updating the
# Mac app can be tested without the real one. It is gone when that machine is. Only for GitHub Actions:
# it makes the computer trust the certificate.
set -euo pipefail
: "${RUNNER_TEMP:?Only for GitHub Actions}"
cd "$RUNNER_TEMP"
password=$(openssl rand -hex 16)

openssl req -x509 -newkey rsa:2048 -nodes -days 2 -sha256 -keyout throwaway.key -out throwaway.pem \
  -subj "/CN=WebUI Client throwaway test certificate" \
  -addext "basicConstraints=critical,CA:false" -addext "keyUsage=critical,digitalSignature" -addext "extendedKeyUsage=critical,codeSigning"
# macOS can't open a .p12 file with OpenSSL's newer default encryption.
openssl pkcs12 -export -inkey throwaway.key -in throwaway.pem -out throwaway.p12 -passout "pass:$password" \
  -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1
sudo security add-trusted-cert -d -r trustRoot -p codeSign -k /Library/Keychains/System.keychain throwaway.pem
echo "$password" > throwaway.password
