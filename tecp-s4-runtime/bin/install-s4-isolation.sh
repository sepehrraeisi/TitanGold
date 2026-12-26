#!/bin/bash
# Install S4 principals, worktrees, wrapper, public trust copy, and stores.
# Does not generate Owner private keys, install API credentials, or activate a Mission Grant.
set -euo pipefail
if [[ "$(id -u)" -ne 0 ]]; then
  echo "INSTALL_REQUIRES_ROOT" >&2
  exit 2
fi
SRC_ROOT="${1:-/home/ubuntu/worktrees/titangold-tecp-s4}"
BASELINE=9aa8b2f01cf715cac8de9189c87e98b634a03329

if ! getent group tecp-s4 >/dev/null; then
  groupadd --system tecp-s4
fi
if ! id tecp-s4-broker >/dev/null 2>&1; then
  useradd --system --create-home --home-dir /var/lib/tecp-s4 --shell /usr/sbin/nologin --gid tecp-s4 tecp-s4-broker
fi

install -d -o root -g root -m 0755 /etc/titangold-s4
install -d -o root -g root -m 0755 /usr/local/lib/tecp-s4
install -d -o root -g root -m 0750 /var/lib/tecp-s4-control
install -d -o root -g tecp-s4 -m 0751 /var/lib/tecp-s4
install -d -o root -g root -m 0700 /var/lib/tecp-s4/task-manager
install -d -o root -g root -m 0700 /var/lib/tecp-s4/authority
install -d -o root -g root -m 0700 /var/lib/tecp-s4/heartbeats
install -d -o root -g root -m 0700 /var/lib/tecp-s4/containment

if [[ -f /etc/titangold-s3/owner-ed25519.pub.pem ]]; then
  install -o root -g root -m 0644 /etc/titangold-s3/owner-ed25519.pub.pem /etc/titangold-s4/owner-ed25519.pub.pem
  install -o root -g root -m 0644 /etc/titangold-s3/kid.txt /etc/titangold-s4/kid.txt
fi

install -o root -g root -m 0000 /dev/null /usr/local/lib/tecp-s4/deny-placeholder
install -o root -g root -m 0755 "$SRC_ROOT/tecp-s4-runtime/bin/tecp-s4-exec" /usr/local/sbin/tecp-s4-exec
install -o root -g root -m 0755 "$SRC_ROOT/tecp-s4-runtime/bin/tecp-s4-contain" /usr/local/sbin/tecp-s4-contain

python3 - <<'PY'
import json, os, pwd, subprocess
slots=[]
for n in range(1,6):
    name=f"tecp-s4-{n}"
    home=f"/var/lib/tecp-s4/home-{n}"
    wt=f"/home/ubuntu/worktrees/titangold-tecp-s4-w{n}"
    try:
        pw=pwd.getpwnam(name)
    except KeyError:
        subprocess.check_call(["useradd","--system","--create-home","--home-dir",home,"--shell","/usr/sbin/nologin","--gid","tecp-s4",name])
        pw=pwd.getpwnam(name)
    os.makedirs(wt, exist_ok=True)
    os.makedirs(home, exist_ok=True)
    os.chmod(home, 0o700)
    slots.append({
        "slot": n,
        "principalId": name,
        "principalUid": pw.pw_uid,
        "sessionId": f"s4-session-{n}",
        "worktreePath": wt,
    })
with open("/etc/titangold-s4/principals.json","w") as f:
    json.dump({"slots": slots}, f, indent=2)
    f.write("\n")
os.chmod("/etc/titangold-s4/principals.json", 0o644)
PY

for n in 1 2 3 4 5; do
  WT="/home/ubuntu/worktrees/titangold-tecp-s4-w${n}"
  if [[ ! -d "$WT/.git" ]]; then
    rm -rf "$WT"
    git -c safe.directory="$SRC_ROOT" clone --no-local "$SRC_ROOT" "$WT"
    git -c safe.directory="$WT" -C "$WT" checkout --detach "$BASELINE"
  fi
  chown -R "tecp-s4-${n}:tecp-s4" "$WT"
  chmod -R u+rwX,g-rwx,o-rwx "$WT"
  chmod 0700 "$WT"
  chown "tecp-s4-${n}:tecp-s4" "/var/lib/tecp-s4/home-${n}"
  chmod 0700 "/var/lib/tecp-s4/home-${n}"
done

rm -rf /usr/local/lib/tecp-s4/srcroot
install -d -o root -g root -m 0755 /usr/local/lib/tecp-s4/srcroot
cp -a "$SRC_ROOT/tecp-s4-runtime" /usr/local/lib/tecp-s4/srcroot/
cp -a "$SRC_ROOT/tecp-task-manager" /usr/local/lib/tecp-s4/srcroot/
cp -a "$SRC_ROOT/tecp" /usr/local/lib/tecp-s4/srcroot/
chown -R root:root /usr/local/lib/tecp-s4/srcroot
chmod -R a-w /usr/local/lib/tecp-s4/srcroot
chmod -R a+rX /usr/local/lib/tecp-s4/srcroot

echo "S4_ISOLATION_INSTALLED"
getent passwd | grep tecp-s4 || true
stat -c '%U %G %a %n' /etc/titangold-s4 /usr/local/sbin/tecp-s4-exec /var/lib/tecp-s4 /var/lib/tecp-s4-control
cat /etc/titangold-s4/principals.json
