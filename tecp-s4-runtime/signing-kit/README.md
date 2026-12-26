# TECP S4 SIMIN signing kit

This kit is non-secret. It never contains the Owner private key.
Canonical payload printer: `print-s4-sign-payload.mjs` in this directory or `tecp-s4-runtime/bin/print-s4-sign-payload.mjs`.

## SIMIN procedure

1. Copy `unsigned-mission-grant.claims.json` and this kit to SIMIN.
2. Recompute the canonical payload:

```bash
node print-s4-sign-payload.mjs unsigned-mission-grant.claims.json > /tmp/s4-grant-payload.txt
sha256sum /tmp/s4-grant-payload.txt
```

3. Confirm the payload hash matches the server-reported canonical payload hash.
4. Sign on SIMIN with the existing Owner Ed25519 private key. Do not copy that key to the server.

```bash
openssl pkeyutl -sign -inkey /path/on/simin/owner-ed25519.pem -rawin -in /tmp/s4-grant-payload.txt -out /tmp/s4-grant.sig
base64 -w0 /tmp/s4-grant.sig > /tmp/s4-grant.sig.b64
```

5. Build the envelope on SIMIN:

```json
{"claims": <unsigned claims>, "signature": "<base64>"}
```

6. Upload only the signed envelope. Do not paste the private key, API key, or signature seed into chat.

## Credential procedure

Do not send the Cursor API key in chat, Git, command arguments, or evidence.

On the server, as root:

```bash
sudo install -o root -g root -m 0400 /path/to/owner-supplied.key /etc/titangold-s4/cursor-api.key
```

The root wrapper opens that file and passes it to the trusted launcher on an inherited file descriptor. After drop, `/etc/titangold-s4` is hidden from the session. Session principals must not be able to read the key file.

Revoke the key from the Cursor dashboard after the operational mission.
