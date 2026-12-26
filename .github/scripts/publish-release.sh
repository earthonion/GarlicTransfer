#!/usr/bin/env bash
# Puts the files of one platform in the GitHub release of RELEASE_TAG, without
# waiting for the other platforms: GitHub can take hours to find a Mac.
#   RELEASE_TAG=v1.2.3 GH_REPO=owner/repo publish-release.sh <folder>
#
# A draft with this tag stays a draft and keeps its text: only files are added.
# Without one, the first platform that is ready opens the release.
set -euo pipefail

folder="$1"
version="${RELEASE_TAG#v}"
[[ "$version" =~ ^[0-9]+(\.[0-9]+){1,2}$ ]] || { echo "::error::$RELEASE_TAG is not a version"; exit 1; }

# The network of a runner can fail for a moment.
again() {
  local try
  for try in 1 2 3 4; do
    "$@" && return 0
    [ "$try" -eq 4 ] || sleep $((try * ${PAUSE:-10}))
  done
  return 1
}

names() { again gh release view "$RELEASE_TAG" --json assets --jq '.assets[].name'; }

# The platforms that have no file yet.
waiting() {
  local listed="$1" left=() platform file
  while read -r platform file; do
    grep -qxF "$file" <<< "$listed" || left+=("$platform")
  done <<END
Windows GarlicTransfer-Setup-$version-x64.exe
Linux GarlicTransfer-$version-x86_64.AppImage
macOS GarlicTransfer-$version-universal.dmg
Android GarlicTransfer-$version.apk
iOS GarlicTransfer-iOS-$version.ipa
END
  local IFS=,
  echo "${left[*]-}" | sed 's/,/, /g'
}

# One line at the top of the notes says which platform is missing. The rest of
# the text is never touched.
MARK='> **Still being built:'
write_line() {
  local before after
  before="$(again gh release view "$RELEASE_TAG" --json body --jq '.body')"
  after="$(awk -v mark="$MARK" 'index($0, mark) == 1 { skip = 1; next } skip && $0 == "" { skip = 0; next } { skip = 0; print }' <<< "$before")"
  if [ -n "$1" ]; then
    after="$(printf '%s %s.** The files are added here as soon as they are ready.\n\n%s' "$MARK" "$1" "$after")"
  fi
  [ "$after" != "$before" ] || return 0
  printf '%s\n' "$after" > "$notes"
  again gh release edit "$RELEASE_TAG" --notes-file "$notes" > /dev/null
}
notes="$(mktemp)"

# The IPA is built under a name with its build number.
for ipa in "$folder"/*.ipa; do
  if [ -e "$ipa" ] && [ "$ipa" != "$folder/GarlicTransfer-iOS-$version.ipa" ]; then mv "$ipa" "$folder/GarlicTransfer-iOS-$version.ipa"; fi
done
files=("$folder"/*)
[ -e "${files[0]}" ] || { echo "::error::No file to publish in $folder"; exit 1; }

# Two platforms can end at the same time: the other one may have created it.
if ! gh release view "$RELEASE_TAG" > /dev/null 2>&1; then
  gh release create "$RELEASE_TAG" --verify-tag --title "$RELEASE_TAG" --generate-notes \
    || again gh release view "$RELEASE_TAG" > /dev/null
fi
again gh release upload "$RELEASE_TAG" "${files[@]}" --clobber
echo "Published: ${files[*]##*/}"

if [ "$(again gh release view "$RELEASE_TAG" --json isDraft --jq '.isDraft')" = 'true' ]; then
  echo "$RELEASE_TAG is a draft: its text is left alone. Still missing: $(waiting "$(names)")"
  exit 0
fi

# Again if a file of another platform came while the notes were written.
listed="$(names)"
for _ in 1 2 3 4 5; do
  left="$(waiting "$listed")"
  write_line "$left"
  sleep "${PAUSE:-10}"
  listed="$(names)"
  [ "$(waiting "$listed")" != "$left" ] || break
done
echo "Still missing: ${left:-nothing}"
