#!/bin/sh
# Fetches the programs Hoard runs into one folder, without installing anything
# system-wide or needing root:
#
#   aria2    Ubuntu's signed packages, unpacked (development only: the Docker
#            image installs aria2 with apt)
#   ytdlp    yt-dlp nightly, from yt-dlp/yt-dlp-nightly-builds
#   ffmpeg   ffmpeg and ffprobe with their shared libraries, from a dated
#            BtbN/FFmpeg-Builds autobuild (bin/ and lib/)
#   quickjs  qjs, from quickjs-ng/quickjs
#
# Usage: fetch-tools.sh [--dest DIR] [--arch amd64|arm64] [TOOL...]
#
# With no TOOL, all four, into .tools/ at the top of the repository. Each tool
# lands in DIR/<tool folder>/ with a tool.json {version, tag, publishedAt, sha256}.
#
# Versions and SHA-256 sums are pinned once, as ARG lines of the Dockerfile; a
# variable of the same name in the environment (the Docker build passes its
# ARGs that way) takes their place. Every download is checked against its
# pinned SHA-256 and nothing is kept when it does not match.
set -eu

root=$(cd "$(dirname "$0")/../.." && pwd)
dest="$root/.tools"
arch=""

while [ $# -gt 0 ]; do
  case "$1" in
    --dest) dest=$2; shift 2 ;;
    --arch) arch=$2; shift 2 ;;
    --) shift; break ;;
    -*) echo "unknown option: $1" >&2; exit 2 ;;
    *) break ;;
  esac
done
[ $# -gt 0 ] || set -- aria2 ytdlp ffmpeg quickjs

[ -n "$arch" ] || arch=$(uname -m)
case "$arch" in
  amd64 | x86_64) arch=amd64 ;;
  arm64 | aarch64) arch=arm64 ;;
  *) echo "unsupported architecture: $arch" >&2; exit 2 ;;
esac

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# The pinned value of $1: the environment's, else the Dockerfile's ARG line.
pin() {
  value=$(printenv "$1" || true)
  if [ -z "$value" ] && [ -f "$root/Dockerfile" ]; then
    value=$(sed -n "s/^ARG $1=//p" "$root/Dockerfile" | head -n 1)
  fi
  if [ -z "$value" ]; then
    echo "no pinned value for $1: set it, or add ARG $1=... to the Dockerfile" >&2
    exit 1
  fi
  printf '%s' "$value"
}

# The pinned SHA-256 of tool prefix $1 for this architecture.
pinned_sha() {
  case "$arch" in
    amd64) pin "${1}_SHA256_AMD64" ;;
    arm64) pin "${1}_SHA256_ARM64" ;;
  esac
}

# Downloads URL $1 to file $2 and checks it against SHA-256 $3.
fetch() {
  echo "fetching $1" >&2
  curl --fail --silent --show-error --location --proto '=https' --tlsv1.2 --retry 3 \
    --output "$2" "$1"
  printf '%s  %s\n' "$3" "$2" | sha256sum -c --quiet - || {
    echo "checksum mismatch for $1" >&2
    rm -f "$2"
    exit 1
  }
}

# Writes $1/tool.json: version $2, tag $3, publish time $4, SHA-256 $5.
describe() {
  printf '{ "version": "%s", "tag": "%s", "publishedAt": "%s", "sha256": "%s" }\n' \
    "$2" "$3" "$4" "$5" > "$1/tool.json"
  chmod 0644 "$1/tool.json"
}

# Replaces folder $1 with the staged folder $2.
place() {
  rm -rf "$1"
  mkdir -p "$(dirname "$1")"
  mv "$2" "$1"
  chmod 0755 "$1"
}

fetch_aria2() {
  (cd "$work" && apt-get download aria2 libaria2-0 libcares2)
  staged="$work/aria2"
  mkdir -p "$staged/root"
  for package in "$work"/*.deb; do
    dpkg-deb -x "$package" "$staged/root"
  done
  cat > "$staged/aria2c" <<'WRAPPER'
#!/bin/sh
# Runs the unpacked aria2c against its unpacked libraries.
here=$(cd "$(dirname "$0")" && pwd)
LD_LIBRARY_PATH="$here/root/usr/lib/x86_64-linux-gnu${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" \
  exec "$here/root/usr/bin/aria2c" "$@"
WRAPPER
  chmod 0755 "$staged/aria2c"
  place "$dest/aria2" "$staged"
  "$dest/aria2/aria2c" --version | head -n 1
}

fetch_ytdlp() {
  version=$(pin YTDLP_VERSION)
  published=$(pin YTDLP_PUBLISHED_AT)
  sha=$(pinned_sha YTDLP)
  case "$arch" in
    amd64) asset=yt-dlp_linux ;;
    arm64) asset=yt-dlp_linux_aarch64 ;;
  esac
  staged="$work/yt-dlp"
  mkdir -p "$staged"
  fetch "https://github.com/yt-dlp/yt-dlp-nightly-builds/releases/download/$version/$asset" \
    "$work/$asset" "$sha"
  install -m 0755 "$work/$asset" "$staged/yt-dlp"
  describe "$staged" "$version" "$version" "$published" "$sha"
  place "$dest/yt-dlp" "$staged"
}

fetch_ffmpeg() {
  tag=$(pin FFMPEG_TAG)
  build=$(pin FFMPEG_BUILD)
  published=$(pin FFMPEG_PUBLISHED_AT)
  sha=$(pinned_sha FFMPEG)
  case "$arch" in
    amd64) base="ffmpeg-$build-linux64-gpl-shared" ;;
    arm64) base="ffmpeg-$build-linuxarm64-gpl-shared" ;;
  esac
  staged="$work/ffmpeg"
  mkdir -p "$staged/bin" "$staged/lib" "$work/unpacked"
  chmod 0755 "$staged/bin" "$staged/lib"
  fetch "https://github.com/BtbN/FFmpeg-Builds/releases/download/$tag/$base.tar.xz" \
    "$work/$base.tar.xz" "$sha"
  # Only the two programs and the libraries; not ffplay, headers, pkgconfig or manuals.
  tar -xJf "$work/$base.tar.xz" -C "$work/unpacked" --no-same-owner --wildcards \
    "$base/bin/ffmpeg" "$base/bin/ffprobe" "$base/lib/*.so.*"
  for program in ffmpeg ffprobe; do
    install -m 0755 "$work/unpacked/$base/bin/$program" "$staged/bin/$program"
  done
  # Each library once, under the name the programs ask for (libavcodec.so.63), as a plain file:
  # install copies what a link points to. The programs find lib/ by their RPATH $ORIGIN/../lib.
  for library in "$work/unpacked/$base/lib/"*.so.*; do
    name=$(basename "$library")
    case "$name" in
      *.so.*.*) ;;
      *) install -m 0755 "$library" "$staged/lib/$name" ;;
    esac
  done
  # The version as ffmpeg itself prints it, which also shows that it finds its libraries.
  version=$("$staged/bin/ffmpeg" -version | sed -n '1s/^ffmpeg version \([^ ]*\).*/\1/p')
  if [ -z "$version" ]; then
    echo "the unpacked ffmpeg does not run here" >&2
    exit 1
  fi
  describe "$staged" "$version" "$tag" "$published" "$sha"
  place "$dest/ffmpeg" "$staged"
}

fetch_quickjs() {
  version=$(pin QJS_VERSION)
  published=$(pin QJS_PUBLISHED_AT)
  sha=$(pinned_sha QJS)
  case "$arch" in
    amd64) asset=qjs-linux-x86_64 ;;
    arm64) asset=qjs-linux-aarch64 ;;
  esac
  staged="$work/quickjs"
  mkdir -p "$staged"
  fetch "https://github.com/quickjs-ng/quickjs/releases/download/v$version/$asset" \
    "$work/$asset" "$sha"
  install -m 0755 "$work/$asset" "$staged/qjs"
  describe "$staged" "$version" "v$version" "$published" "$sha"
  place "$dest/quickjs" "$staged"
}

mkdir -p "$dest"
for tool in "$@"; do
  case "$tool" in
    aria2) fetch_aria2 ;;
    ytdlp) fetch_ytdlp ;;
    ffmpeg) fetch_ffmpeg ;;
    quickjs) fetch_quickjs ;;
    *) echo "unknown tool: $tool (aria2, ytdlp, ffmpeg or quickjs)" >&2; exit 2 ;;
  esac
done
