#!/usr/bin/env bash
# Waits, inside a running workflow, until every job of this run whose name matches a pattern has
# finished, and fails unless all of them succeeded.
#
# Why this exists instead of `needs:`. A job that `needs` another starts its runner only after the
# other finishes, and then spends ~30 seconds on checkout and install before doing anything. For a
# job that only merges results, that is most of its run time, added to the wall clock. Starting it
# with the rest of the run and waiting here lets the install happen while the jobs it waits for are
# still working.
#
# It never turns a failure into a pass: a matching job that ends in anything but `success`, a
# guard job that fails before the matching jobs exist, and running out of time all exit 1.
#
# Usage: wait-for-jobs.sh <name-regex> <expected-count> <guard-job-name>
#   name-regex      extended regex matched against the job names of this run
#   expected-count  how many jobs must match; fewer after the guard finished is an error
#   guard-job-name  the job the matching jobs depend on (e.g. the build); if it ends without
#                   success the matching jobs never run, and this exits 1 instead of waiting
#
# Needs GH_TOKEN with `actions: read`, and GITHUB_REPOSITORY / GITHUB_RUN_ID, which the runner sets.
# `filter=latest` reads the newest attempt of each job, so a re-run of failed jobs sees the shards
# that passed in the first attempt.
set -euo pipefail

pattern="$1"
expected="$2"
guard="$3"
poll_seconds=10
deadline=$((SECONDS + 25 * 60))
api_failures=0

while true; do
  # One failed API call is a network blip, not a verdict on the jobs. Five in a row is not a blip.
  if ! jobs_json="$(gh api "repos/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}/jobs?filter=latest&per_page=100")"; then
    api_failures=$((api_failures + 1))
    if [ "${api_failures}" -ge 5 ]; then
      echo "::error::the jobs API failed ${api_failures} times in a row; cannot tell whether the jobs passed"
      exit 1
    fi
    echo "::warning::jobs API call failed (${api_failures} in a row), retrying"
    sleep "${poll_seconds}"
    continue
  fi
  api_failures=0

  guard_state="$(jq -r --arg name "${guard}" \
    '[.jobs[] | select(.name == $name)] | if length == 0 then "absent" else (.[0].status + "/" + (.[0].conclusion // "none")) end' \
    <<<"${jobs_json}")"
  case "${guard_state}" in
    completed/success | in_progress/* | queued/* | waiting/* | pending/* | absent) ;;
    *)
      echo "::error::${guard} ended as ${guard_state}; the jobs this waits for will not run"
      exit 1
      ;;
  esac

  matching="$(jq -c --arg re "${pattern}" '[.jobs[] | select(.name | test($re))]' <<<"${jobs_json}")"
  total="$(jq 'length' <<<"${matching}")"
  done_count="$(jq '[.[] | select(.status == "completed")] | length' <<<"${matching}")"
  failed="$(jq -r '[.[] | select(.status == "completed" and .conclusion != "success") | "\(.name): \(.conclusion)"] | join(", ")' <<<"${matching}")"

  if [ -n "${failed}" ]; then
    echo "::error::jobs this merge depends on did not succeed: ${failed}"
    exit 1
  fi
  if [ "${total}" -gt "${expected}" ]; then
    echo "::error::${total} jobs match /${pattern}/ but ${expected} were expected; the pattern or the count is stale"
    exit 1
  fi
  if [ "${total}" -eq "${expected}" ] && [ "${done_count}" -eq "${expected}" ]; then
    echo "all ${expected} jobs matching /${pattern}/ succeeded"
    exit 0
  fi
  if [ "${SECONDS}" -ge "${deadline}" ]; then
    echo "::error::timed out after 25 minutes with ${done_count} of ${expected} jobs matching /${pattern}/ finished"
    exit 1
  fi
  echo "${done_count} of ${expected} finished (${total} started), ${guard}: ${guard_state}"
  sleep "${poll_seconds}"
done
