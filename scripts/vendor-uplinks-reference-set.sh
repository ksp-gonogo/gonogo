#!/usr/bin/env bash
# Pack `KspGonogo.Sitrep.Contract` from ONE gonogo commit into the local NuGet
# feed of a THROWAWAY gonogo-uplinks checkout, to try the Uplinks against code
# that is not released yet.
#
#   scripts/vendor-uplinks-reference-set.sh <gonogo-uplinks scratch checkout> [<gonogo ref>]
#
# THE RESULT IS NEVER COMMITTED. gonogo-uplinks pins one published Gonogo
# version: the npm and nuget.org packages of a release or release candidate, byte
# for byte, and its `tooling/check-vendor-pins.mjs` refuses anything packed here.
# This script does not move that pin. To move it to code that has no published
# version yet, publish a candidate (`release.yml` on staging with `-f rc=true`)
# and follow that repository's docs/building.md.
#
# The ref defaults to HEAD. Sources are taken from the COMMIT with `git archive`,
# never from the working tree, so an uncommitted edit under mod/ cannot reach the
# package and the sha in its version is the whole truth about its origin.
#
# It changes two things in the target:
#
#   vendor/nuget/KspGonogo.Sitrep.Contract.<version>.nupkg   the package, the only one in the feed
#   Directory.Build.props, GonogoContractVersion             the version every project references
#
# THE VERSION NAMES THE COMMIT: <release>-commit.g<first 12 of the sha>. NuGet
# keeps a machine-wide cache keyed by id and version, and would go on serving the
# first bytes it ever saw under a version that was packed twice. A version that
# moves with the commit cannot be stale, on a developer's machine or on a runner.
#
# The package is what a plugin, a contract slice, a test project and codegen all
# resolve: Sitrep.Contract for net472 and netstandard2.0, TestSupport and
# Sitrep.Core beside it for net10.0, and the codegen twin with CodegenTwin.props
# in its codegen folder.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." 2>/dev/null && pwd)"
if [ -z "$ROOT" ] || [ ! -f "$ROOT/pnpm-workspace.yaml" ]; then
  echo "✖ vendor: could not resolve the gonogo repo root from $0"
  exit 1
fi

TARGET="${1:-}"
REF="${2:-HEAD}"
if [ -z "$TARGET" ]; then
  echo "usage: $0 <gonogo-uplinks scratch checkout> [<gonogo ref>]"
  exit 2
fi
TARGET="$(cd "$TARGET" 2>/dev/null && pwd)" || {
  echo "✖ vendor: $1 is not a directory"
  exit 1
}
# Directory.Build.props is where every project there reads the package version
# from, so a target without that property is not the repo this feed is for.
PROPS="$TARGET/Directory.Build.props"
if [ ! -f "$PROPS" ] || [ ! -d "$TARGET/uplinks" ] \
  || ! grep -q "<GonogoContractVersion>" "$PROPS"; then
  echo "✖ vendor: $TARGET does not look like a gonogo-uplinks checkout"
  echo "  (expected uplinks/ and a Directory.Build.props declaring GonogoContractVersion)"
  exit 1
fi

SHA="$(git -C "$ROOT" rev-parse --verify "$REF^{commit}")"
# Resolved, because macOS hands out /var/folders/... and /var is a symlink to
# /private/var: packed from the unresolved path, the package silently loses
# lib/net10.0/Sitrep.Core.dll, which an in-tree pack or a resolved path keeps.
WORK="$(cd "$(mktemp -d)" && pwd -P)"
trap 'rm -rf "$WORK"' EXIT

echo "vendor: packing KspGonogo.Sitrep.Contract from gonogo $SHA"
git -C "$ROOT" archive "$SHA" \
  mod/Directory.Build.props \
  mod/CodegenTwin.props \
  mod/Sitrep.Contract \
  mod/Sitrep.Contract.Codegen \
  mod/Sitrep.Contract.Package \
  mod/Sitrep.Contract.TestSupport \
  mod/Sitrep.Core \
  packages/app/package.json \
  | tar -x -C "$WORK"

RELEASE="$(sed -n 's/^  "version": "\([0-9][0-9.]*\)",\{0,1\}$/\1/p' "$WORK/packages/app/package.json" | head -1)"
if [ -z "$RELEASE" ]; then
  echo "✖ vendor: could not read the release version from packages/app/package.json at $SHA"
  exit 1
fi
VERSION="$RELEASE-commit.g${SHA:0:12}"

# The archive is not a git checkout, so SourceLink has no commit to point at. The
# package's nuspec still carries the repository URL, which the csproj states.
dotnet pack "$WORK/mod/Sitrep.Contract.Package/Sitrep.Contract.Package.csproj" \
  -c Release -o "$WORK/out" --nologo -v quiet -clp:ErrorsOnly \
  -p:PackageVersion="$VERSION" -p:EnableSourceLink=false -p:EmbedUntrackedSources=false

NUPKG="$WORK/out/KspGonogo.Sitrep.Contract.$VERSION.nupkg"
if [ ! -f "$NUPKG" ]; then
  echo "✖ vendor: the pack produced no $NUPKG"
  exit 1
fi
# The archive is only the commit's own files, so a pack of it can differ from a
# pack of the tree it came from only by losing something. When the ref is the
# checked-out commit the two are compared, and every assembly the in-tree pack
# carries must be in this one.
if [ "$SHA" = "$(git -C "$ROOT" rev-parse HEAD)" ]; then
  INTREE="$WORK/intree"
  dotnet pack "$ROOT/mod/Sitrep.Contract.Package/Sitrep.Contract.Package.csproj" \
    -c Release -o "$INTREE" --nologo -v quiet -clp:ErrorsOnly \
    -p:PackageVersion="$VERSION" -p:EnableSourceLink=false -p:EmbedUntrackedSources=false
  MISSING="$(comm -23 \
    <(unzip -Z1 "$INTREE/KspGonogo.Sitrep.Contract.$VERSION.nupkg" | grep '\.dll$' | sort) \
    <(unzip -Z1 "$NUPKG" | grep '\.dll$' | sort))"
  if [ -n "$MISSING" ]; then
    echo "✖ vendor: the package packed from the archive lacks assemblies the in-tree pack has:"
    echo "$MISSING"
    exit 1
  fi
fi
# A package that lost a group or its codegen folder restores cleanly and fails
# later in every Uplink at once, so what it must hold is checked here by name.
# grep -q exits at the first match, which kills unzip with SIGPIPE under pipefail
# and reads as a missing member, so the listing is captured before it is searched.
LISTING="$(unzip -Z1 "$NUPKG")"
for member in \
  lib/net472/Sitrep.Contract.dll \
  lib/netstandard2.0/Sitrep.Contract.dll \
  lib/net10.0/Sitrep.Contract.dll \
  lib/net10.0/Sitrep.Contract.TestSupport.dll \
  lib/net10.0/Sitrep.Core.dll \
  codegen/Sitrep.Contract.dll \
  codegen/CodegenTwin.props; do
  if ! grep -qx "$member" <<<"$LISTING"; then
    echo "✖ vendor: the package packed from $SHA holds no $member"
    exit 1
  fi
done

FEED="$TARGET/vendor/nuget"
mkdir -p "$FEED"
# One package in the feed: an older one left beside it would still satisfy a
# project whose version nobody moved.
find "$FEED" -maxdepth 1 -name 'KspGonogo.Sitrep.Contract.*.nupkg' -delete
cp "$NUPKG" "$FEED/"

sed -i.bak "s|<GonogoContractVersion>[^<]*</GonogoContractVersion>|<GonogoContractVersion>$VERSION</GonogoContractVersion>|" "$PROPS"
rm -f "$PROPS.bak"
if ! grep -q "<GonogoContractVersion>$VERSION</GonogoContractVersion>" "$PROPS"; then
  echo "✖ vendor: could not write GonogoContractVersion into $PROPS"
  exit 1
fi

echo "vendor: $FEED/KspGonogo.Sitrep.Contract.$VERSION.nupkg"
echo "vendor: GonogoContractVersion is $VERSION, for this scratch checkout only"
