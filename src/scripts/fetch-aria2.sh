#!/bin/sh
# Unpacks Ubuntu's signed aria2 packages into .tools/aria2, without installing
# anything system-wide or needing root. Development only: the Docker image
# installs aria2 itself.
set -eu

root=$(cd "$(dirname "$0")/../.." && pwd)
dest="$root/.tools/aria2"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

(cd "$work" && apt-get download aria2 libaria2-0 libcares2)
rm -rf "$dest"
mkdir -p "$dest/root"
for package in "$work"/*.deb; do
  dpkg-deb -x "$package" "$dest/root"
done

cat > "$dest/aria2c" <<'WRAPPER'
#!/bin/sh
# Runs the unpacked aria2c against its unpacked libraries.
here=$(cd "$(dirname "$0")" && pwd)
LD_LIBRARY_PATH="$here/root/usr/lib/x86_64-linux-gnu${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" \
  exec "$here/root/usr/bin/aria2c" "$@"
WRAPPER
chmod +x "$dest/aria2c"
"$dest/aria2c" --version | head -1
