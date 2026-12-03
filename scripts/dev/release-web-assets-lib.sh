#!/usr/bin/env bash
# Web build + hashed asset archive for wezdeck-release.sh (sourced; uses its
# BATCH_TREE, STATE, RUN, REPO, prev_deployed and phase).
#
# Each deploy carries the archive at $STATE/release/web-assets: old hashed
# chunks, so a page still open on an older build can lazy-load. An archived
# file's mtime is the last deploy it was current in; files older than
# WEZDECK_RELEASE_ASSET_KEEP_DAYS (default 2) are pruned before each deploy —
# only pages left open that long lose a lazy chunk, and they already show the
# new-version banner. Unpruned, the archive grew ~2.8k files a day and hit
# the 19000-file guard (2026-12-03).

# vite build into the batch tree, then list the build's own assets outside
# client/ (not uploaded): a reused dist also holds the archive an earlier
# (maybe failed) deploy merged in, and must be told apart from it
build_web() { # want
  phase "vite build $1"
  (cd "$BATCH_TREE/web" && WEZDECK_BUILD_ID="$1" corepack pnpm exec vite build) || return 1
  find "$BATCH_TREE/web/dist/client/assets" -maxdepth 1 -type f -printf '%f\0' \
    >"$BATCH_TREE/web/dist/current-assets"
}

# build (or reuse) dist for WANT, then merge the pruned archive into it.
# Sets WEB_REUSED (' (reused dist)' or ''). DEPLOYED: the live build id.
web_assets_stage() { # want deployed
  local want="$1" deployed="$2" built assets archive current old_tree file
  local relative keep_days keep_min pruned asset_count
  assets="$BATCH_TREE/web/dist/client/assets"
  current="$BATCH_TREE/web/dist/current-assets"
  archive="$STATE/release/web-assets"
  WEB_REUSED=''
  built="$(sed -n 's/.*"buildId":"\([^"]*\)".*/\1/p' "$BATCH_TREE/web/dist/client/build.json" 2>/dev/null)"
  if [[ "$built" == "$want" && -f "$current" ]]; then
    WEB_REUSED=' (reused dist)'
    while IFS= read -r -d '' file; do
      grep -qzxF -- "${file##*/}" "$current" || rm -f -- "$file"
    done < <(find "$assets" -maxdepth 1 -type f -print0)
  else
    build_web "$want" || return 1
  fi
  mkdir -p "$archive" "$assets" || return 1
  if [[ ! -f "$archive/.bootstrapped" && -n "${prev_deployed:-}" ]]; then
    old_tree="$RUN/previous-web"
    phase "archive assets from deployed web ${prev_deployed:0:8}"
    git clone -q --shared --no-checkout "$REPO" "$old_tree" || return 1
    git -C "$old_tree" checkout --detach -q "$prev_deployed" || return 1
    ln -s "$REPO/web/node_modules" "$old_tree/web/node_modules" || return 1
    (cd "$old_tree/web" && WEZDECK_BUILD_ID="${deployed:-$prev_deployed}" corepack pnpm exec vite build) || return 1
    cp -an "$old_tree/web/dist/client/assets/." "$archive/" || return 1
    touch "$archive/.bootstrapped"
  fi
  keep_days="${WEZDECK_RELEASE_ASSET_KEEP_DAYS:-2}"
  keep_min=$((keep_days * 1440))
  pruned="$(find "$archive" -maxdepth 1 -type f ! -name .bootstrapped \
    -mmin "+$keep_min" -print -delete | wc -l)"
  echo "web assets: pruned $pruned archived files not current for $keep_days days"
  while IFS= read -r -d '' file; do
    relative="${file#"$archive"/}"
    [[ "$relative" == .bootstrapped ]] && continue
    if [[ -e "$assets/$relative" ]]; then
      cmp -s "$file" "$assets/$relative" || {
        echo "web asset hash collision: $relative" >&2; return 1;
      }
    else
      install -m 644 "$file" "$assets/$relative" || return 1
    fi
  done < <(find "$archive" -maxdepth 1 -type f -print0)
  asset_count="$(find "$assets" -maxdepth 1 -type f | wc -l)"
  if ((asset_count > 19000)); then
    echo "web assets: $asset_count files exceed the release guard (19000)" >&2
    return 1
  fi
  echo "web assets: $asset_count current and archived files"
}

# after a good deploy: add the build's own assets to the archive; ones
# already there are still current, so their keep window starts again
web_assets_archive() {
  local assets="$BATCH_TREE/web/dist/client/assets" archive="$STATE/release/web-assets" relative
  while IFS= read -r -d '' relative; do
    if [[ -e "$archive/$relative" ]]; then
      cmp -s "$assets/$relative" "$archive/$relative" || {
        echo "web asset archive collision: $relative" >&2; return 1;
      }
      touch "$archive/$relative" || return 1
    else
      install -m 644 "$assets/$relative" "$archive/$relative" || return 1
    fi
  done <"$BATCH_TREE/web/dist/current-assets"
  touch "$archive/.bootstrapped"
}
