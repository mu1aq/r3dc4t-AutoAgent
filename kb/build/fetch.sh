#!/bin/sh
# Clone each source as small as it can be cloned.
#
# The repositories are 1.3 GB, 1.0 GB and 244 MB of git history respectively, and
# none of that history is wanted: a blobless, single-branch, depth-1 clone with a
# sparse checkout of only the files we index brings hacktricks to 20 MB and
# PoC-in-GitHub to 70 MB, which the indexer then compacts further.
set -eu
DEST=${1:-/src}
mkdir -p "$DEST"

fetch() {
  id=$1 repo=$2 branch=$3 patterns=$4
  # A bare owner/name is github; anything with a scheme is cloned as given, which
  # is how exploitdb comes from gitlab without a second code path.
  case "$repo" in
    *://*) url=$repo ;;
    *)     url="https://github.com/$repo.git" ;;
  esac
  echo "== $id ($url@$branch, $patterns)"
  rm -rf "$DEST/$id"
  git clone --depth 1 --single-branch --no-tags --branch "$branch" \
            --filter=blob:none --sparse "$url" "$DEST/$id"
  # --no-cone, because the selection is by EXTENSION and cone mode only takes
  # directories. A driver sample or a wiki image is never fetched this way.
  # Unquoted on purpose: a source may name several patterns, and exploitdb names
  # two CSVs plus, when KB_EXPLOIT_CODE=1, the 278 MB of exploit code itself.
  if [ "$id" = exploitdb ] && [ "${KB_EXPLOIT_CODE:-0}" = 1 ]; then
    patterns="$patterns /exploits/** /shellcodes/**"
  fi
  # shellcheck disable=SC2086
  git -C "$DEST/$id" sparse-checkout set --no-cone $patterns
  rm -rf "$DEST/$id/.git"
  du -sh "$DEST/$id"
}

grep -v '^#' /kb/sources.tsv | while IFS="$(printf '\t')" read -r id repo branch pattern _rest; do
  [ -n "${id:-}" ] || continue
  fetch "$id" "$repo" "$branch" "$pattern"
done
echo "== fetched"
du -sh "$DEST"
