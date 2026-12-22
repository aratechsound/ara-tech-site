#!/usr/bin/env bash
set -euo pipefail
export LC_ALL=C
export ARA_CI_FIXTURE=isolated-container
export CI=true
mkdir -p /workspace/work/repo /workspace/outputs/ARA-CASE-001R2-audit /workspace/outputs/ARA-CASE-001R3-audit /tmp/ara-ci-fixture
pids=()
cleanup() {
  rc=$?
  trap - EXIT INT TERM
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
  for pid in "${pids[@]}"; do wait "$pid" 2>/dev/null || true; done
  if [[ -f /tmp/ara-ci-fixture/pg-data/postmaster.pid ]]; then
    runuser -u postgres -- pg_ctl -D /tmp/ara-ci-fixture/pg-data -m immediate -w stop
  fi
  printf 'exit_code=%s\nfixture_processes_stopped=true\n' "$rc" > /workspace/outputs/CLEANUP.txt
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
bash /source/tests/ci/materialize-git-checkout.sh /ci-source.bundle /workspace/work/repo \
  "${ARA_CI_SOURCE_HEAD:-}" "${ARA_CI_SOURCE_TREE:-}" "${ARA_CI_SOURCE_HISTORY:-}" > /workspace/outputs/GIT_CHECKOUT.txt
cat /workspace/outputs/GIT_CHECKOUT.txt
cd /workspace/work/repo
ln -s /opt/ara-ci/node_modules node_modules
[[ $(node --version) == v22.* ]]
[[ $(git rev-parse --is-shallow-repository) == false ]]
git cat-file -e cac44214dba8f273377ab66fc95b2aad7e4fc38d^{commit}
{ cat /etc/os-release; node --version; pnpm --version; postgres --version; postgrest --version; git rev-parse HEAD HEAD^{tree}; git write-tree; } > /workspace/outputs/RUNTIME.txt
[[ $(wc -l < /proc/net/route) -eq 1 ]]
# Fixture listeners sit inside Linux's ephemeral range. Reserve them in this
# network namespace before psql connects, so TIME_WAIT clients cannot take them.
python3 - <<'PY'
import json
from pathlib import Path
raw = Path('/proc/sys/net/ipv4/ip_local_reserved_ports').read_text().strip()
reserved = set()
for part in raw.split(','):
    if not part:
        continue
    endpoints = [int(value) for value in part.split('-')]
    reserved.update(range(endpoints[0], endpoints[-1] + 1))
expected = {55437, 55439, 55442, 55443, 55444}
assert expected <= reserved, 'CI fixture ports are not reserved from ephemeral allocation'
Path('/workspace/outputs/FIXTURE_RESERVED_PORTS.json').write_text(json.dumps({'ports': sorted(expected), 'kernel_value': raw, 'verified': True}) + '\n')
print('FIXTURE_RESERVED_PORTS=PASS')
PY
chown postgres:postgres /tmp/ara-ci-fixture
runuser -u postgres -- initdb -D /tmp/ara-ci-fixture/pg-data -U fixture_admin -A trust --encoding=UTF8 --locale=C
runuser -u postgres -- pg_ctl -D /tmp/ara-ci-fixture/pg-data -l /tmp/ara-ci-fixture/postgres.log -o '-h 127.0.0.1 -p 55437' -w start
for mode in --final --guards --legacy --r3; do
  python3 tests/start-ara-case-postgres.py --ci "$mode"
done
for config in /tmp/ara-ci-fixture/postgrest-{final,guards,legacy,r3}.conf; do
  postgrest "$config" > "/workspace/outputs/$(basename "$config").log" 2>&1 &
  pids+=("$!")
done
wait_url() {
  for attempt in {1..60}; do
    if curl --silent --fail "$1" > /dev/null; then return 0; fi
    sleep 1
  done
  echo "Fixture readiness failed: $1" >&2
  return 1
}
for port in 55442 55443 55439 55444; do wait_url "http://127.0.0.1:$port/"; done
node tests/ci/casedesk-production.cjs
node tests/ci/casedesk-compat.cjs
pushd /workspace/work/legacy
node tests/ara-case-r2-local-preview.cjs > /workspace/outputs/R2_SERVER.log 2>&1 &
pids+=("$!")
node tests/ara-case-r3-server.cjs > /workspace/outputs/R3_SERVER.log 2>&1 &
pids+=("$!")
wait_url http://127.0.0.1:8872/fixture-info
wait_url 'http://127.0.0.1:8875/api/pa-inquiry?general_config=1'
printf 'postgresql=ready\npostgrest4=ready\nhttp_fixture2=ready\nnetwork=none\n' > /workspace/outputs/FIXTURE_READY.txt
# Exercise the retained mail-classification entry and response races before
# other validators populate the isolated mailbox fixture.
LC_ALL=C.UTF-8 node tests/browser/ara-case-001r2.cjs
popd
bash tests/ci/test-git-checkout.sh > /workspace/outputs/GIT_INITIALIZATION_TESTS.log
cat /workspace/outputs/GIT_INITIALIZATION_TESTS.log
node tests/ci/validate-security-checks.cjs
node tests/browser/works-reviewed-publication.cjs
# PAUI-138 checks the retained PA fixture. The site gate above checks the actual deployment.
node tests/ci/paui138-ci-gate.cjs
