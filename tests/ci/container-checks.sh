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
bash tests/ci/test-git-checkout.sh > /workspace/outputs/GIT_INITIALIZATION_TESTS.log
cat /workspace/outputs/GIT_INITIALIZATION_TESTS.log
node tests/ci/validate-security-checks.cjs
node tests/browser/works-reviewed-publication.cjs
node tests/ci/paui138-ci-gate.cjs
