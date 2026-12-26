#!/bin/bash
# Install S5 principals, worktrees, wrapper, public trust copy, and stores.
# Does not generate Owner private keys, install API credentials, or activate a Mission Grant.
set -euo pipefail
if [[ "$(id -u)" -ne 0 ]]; then
  echo "INSTALL_REQUIRES_ROOT" >&2
  exit 2
fi
SRC_ROOT="${1:-/home/ubuntu/worktrees/titangold-tecp-s5}"
if [[ -n "$(git -c "safe.directory=${SRC_ROOT}" -C "$SRC_ROOT" status --porcelain)" ]]; then
  echo "S5_INSTALL_DIRTY_SOURCE" >&2
  exit 2
fi
BASELINE="$(git -c "safe.directory=${SRC_ROOT}" -C "$SRC_ROOT" rev-parse HEAD)"
TREE="$(git -c "safe.directory=${SRC_ROOT}" -C "$SRC_ROOT" rev-parse 'HEAD^{tree}')"
TREE_DIGEST="$(python3 - "$BASELINE" "$TREE" <<'PY'
import hashlib, sys
print(hashlib.sha256(f"{sys.argv[1]}:{sys.argv[2]}".encode()).hexdigest())
PY
)"

# S5 must never reuse S4 stores, wrappers, credentials, or worktrees.
for forbidden in /var/lib/tecp-s4 /var/lib/tecp-s4-control /etc/titangold-s4 /usr/local/lib/tecp-s4 /usr/local/sbin/tecp-s4-exec; do
  if [[ "$SRC_ROOT" == "$forbidden" || "$SRC_ROOT" == "$forbidden/"* ]]; then
    echo "S5_INSTALL_MUST_NOT_USE_S4_SOURCE:$forbidden" >&2
    exit 2
  fi
done

if ! getent group tecp-s5 >/dev/null; then
  groupadd --system tecp-s5
fi
if ! id tecp-s5-broker >/dev/null 2>&1; then
  useradd --system --create-home --home-dir /var/lib/tecp-s5 --shell /usr/sbin/nologin --gid tecp-s5 tecp-s5-broker
fi

install -d -o root -g root -m 0755 /etc/titangold-s5
install -d -o root -g root -m 0755 /usr/local/lib/tecp-s5
install -d -o root -g root -m 0750 /var/lib/tecp-s5-control
install -d -o root -g root -m 0750 /var/lib/tecp-s5-control/evidence-custody
install -d -o root -g root -m 0700 /var/lib/tecp-s5-control/bridge-mutation-locks
install -d -o root -g root -m 0700 /var/lib/tecp-s5-control/slot-locks
install -d -o root -g root -m 0700 /var/lib/tecp-s5-control/slot-launches
install -d -o root -g tecp-s5 -m 0751 /var/lib/tecp-s5
PROVISIONING_GROUP="$(getent passwd 1000 | cut -d: -f4)"
PROVISIONING_GROUP_NAME="$(getent group "$PROVISIONING_GROUP" | cut -d: -f1)"
if [[ -z "$PROVISIONING_GROUP_NAME" ]]; then
  echo "S5_INSTALL_PROVISIONING_GROUP_MISSING" >&2
  exit 2
fi
install -d -o root -g root -m 0700 /var/lib/tecp-s5/task-manager
install -d -o root -g root -m 0700 /var/lib/tecp-s5-control/session-instructions
install -o root -g root -m 0600 /dev/null /var/lib/tecp-s5-control/consumed.jti.log
install -o root -g root -m 0600 /dev/null /var/lib/tecp-s5-control/revoked.jti.log
printf '%s\n' 'http://127.0.0.1:5001/api/v1/tecp/session/owner' > /etc/titangold-s5/control-center-endpoint
chown root:root /etc/titangold-s5/control-center-endpoint
chmod 0644 /etc/titangold-s5/control-center-endpoint
install -d -o root -g root -m 0700 /var/lib/tecp-s5/authority
install -d -o root -g root -m 0700 /var/lib/tecp-s5/heartbeats
install -d -o root -g root -m 0700 /var/lib/tecp-s5/containment

if [[ -f /etc/titangold-s3/owner-ed25519.pub.pem ]]; then
  install -o root -g root -m 0644 /etc/titangold-s3/owner-ed25519.pub.pem /etc/titangold-s5/owner-ed25519.pub.pem
  install -o root -g root -m 0644 /etc/titangold-s3/kid.txt /etc/titangold-s5/kid.txt
fi
if [[ -n "${TECP_OWNER_USER_ID:-}" ]]; then
  printf '%s\n' "$TECP_OWNER_USER_ID" > /etc/titangold-s5/owner-user-id
  chown root:root /etc/titangold-s5/owner-user-id
  chmod 0644 /etc/titangold-s5/owner-user-id
fi

install -o root -g root -m 0000 /dev/null /usr/local/lib/tecp-s5/deny-placeholder
install -o root -g root -m 0755 "$SRC_ROOT/tecp-s5-runtime/bin/tecp-s5-exec" /usr/local/sbin/tecp-s5-exec
install -o root -g root -m 0755 "$SRC_ROOT/tecp-s5-runtime/bin/tecp-s5-contain" /usr/local/sbin/tecp-s5-contain
install -o root -g root -m 0755 "$SRC_ROOT/tecp-s5-runtime/bin/tecp-s5-bridge" /usr/local/sbin/tecp-s5-bridge
python3 - "$BASELINE" "$TREE_DIGEST" <<'PY'
import json, time, os
record = {
    "kind": "TECP_S5_INSTALLATION_BASELINE_V1",
    "sourceCommitSha": os.environ.get("BASELINE") or __import__("sys").argv[1],
    "sourceTreeDigest": __import__("sys").argv[2],
    "installedAtMs": int(time.time() * 1000),
}
path = "/etc/titangold-s5/installation-baseline.json"
with open(path, "w", encoding="utf-8") as handle:
    json.dump(record, handle, indent=2)
    handle.write("\n")
os.chmod(path, 0o644)
PY
chown root:root /etc/titangold-s5/installation-baseline.json

python3 - <<'PY'
import json, os, pwd, subprocess
slots=[]
for n in range(1,6):
    name=f"tecp-s5-{n}"
    home=f"/var/lib/tecp-s5/home-{n}"
    wt=f"/home/ubuntu/worktrees/titangold-tecp-s5-w{n}"
    try:
        pw=pwd.getpwnam(name)
    except KeyError:
        subprocess.check_call(["useradd","--system","--create-home","--home-dir",home,"--shell","/usr/sbin/nologin","--gid","tecp-s5",name])
        pw=pwd.getpwnam(name)
    os.makedirs(wt, exist_ok=True)
    os.makedirs(home, exist_ok=True)
    os.chmod(home, 0o700)
    slots.append({
        "slot": n,
        "principalId": name,
        "principalUid": pw.pw_uid,
        "sessionId": f"s5-session-{n}",
        "worktreePath": wt,
    })
with open("/etc/titangold-s5/principals.json","w") as f:
    json.dump({"slots": slots}, f, indent=2)
    f.write("\n")
os.chmod("/etc/titangold-s5/principals.json", 0o644)
PY

for n in 1 2 3 4 5; do
  WT="/home/ubuntu/worktrees/titangold-tecp-s5-w${n}"
  if [[ ! -d "$WT/.git" ]]; then
    rm -rf "$WT"
    git -c safe.directory="$SRC_ROOT" clone --no-local "$SRC_ROOT" "$WT"
    git -c safe.directory="$WT" -C "$WT" checkout --detach "$BASELINE"
  fi
  chown -R "tecp-s5-${n}:tecp-s5" "$WT"
  chmod -R u+rwX,g-rwx,o-rwx "$WT"
  chmod 0700 "$WT"
  chown "tecp-s5-${n}:tecp-s5" "/var/lib/tecp-s5/home-${n}"
  chmod 0700 "/var/lib/tecp-s5/home-${n}"
done

rm -rf /usr/local/lib/tecp-s5/srcroot
install -d -o root -g root -m 0755 /usr/local/lib/tecp-s5/srcroot
cp -a "$SRC_ROOT/tecp-s5-runtime" /usr/local/lib/tecp-s5/srcroot/
cp -a "$SRC_ROOT/tecp-task-manager" /usr/local/lib/tecp-s5/srcroot/
cp -a "$SRC_ROOT/tecp" /usr/local/lib/tecp-s5/srcroot/
chown -R root:root /usr/local/lib/tecp-s5/srcroot
chmod -R a-w /usr/local/lib/tecp-s5/srcroot
chmod -R a+rX /usr/local/lib/tecp-s5/srcroot

if ! pgrep -f '/usr/local/sbin/tecp-s5-bridge' >/dev/null 2>&1; then
  nohup /usr/local/sbin/tecp-s5-bridge >/var/lib/tecp-s5-control/bridge.log 2>&1 &
fi

echo "S5_ISOLATION_INSTALLED"
getent passwd | grep tecp-s5 || true
stat -c '%U %G %a %n' /etc/titangold-s5 /usr/local/sbin/tecp-s5-exec /var/lib/tecp-s5 /var/lib/tecp-s5-control
cat /etc/titangold-s5/principals.json
