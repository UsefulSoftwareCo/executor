#!/bin/sh
# Package the native Git server and startup tools, without Debian's Perl tooling, for the
# architecture named by $1 (a Debian architecture: amd64 or arm64). The packages are unpacked
# into a separate root and their libraries found from each executable's ELF headers, so nothing
# of the target architecture runs and an amd64 machine packages arm64 without emulation.
set -eu

arch="$1"
snapshot="${2:?the Debian archive snapshot to package from, such as 20261120T000000Z}"
case "$arch" in
  amd64) triple=x86_64-linux-gnu ;;
  arm64) triple=aarch64-linux-gnu ;;
  *) echo "No packaging for architecture $arch" >&2; exit 1 ;;
esac
[ "$arch" = "$(dpkg --print-architecture)" ] || dpkg --add-architecture "$arch"
# One dated snapshot of Debian's archive, so the packages change only when the date in the
# Dockerfile changes, and a security update reaches the image by moving that date.
rm -f /etc/apt/sources.list.d/debian.sources
{
  echo "deb [check-valid-until=no] https://snapshot.debian.org/archive/debian/$snapshot/ bookworm main"
  echo "deb [check-valid-until=no] https://snapshot.debian.org/archive/debian/$snapshot/ bookworm-updates main"
  echo "deb [check-valid-until=no] https://snapshot.debian.org/archive/debian-security/$snapshot/ bookworm-security main"
} > /etc/apt/sources.list
apt-get -o Acquire::Retries=3 update
apt-get install -y --no-install-recommends binutils

# Keep attribution and exact package versions for the copied system components.
set -- git gosu dash coreutils libc6 libpcre2-8-0 zlib1g libselinux1 \
  libcurl3-gnutls libnghttp2-14 libidn2-0 librtmp1 libssh2-1 libpsl5 libnettle8 libgnutls30 \
  libgssapi-krb5-2 libldap-2.5-0 libzstd1 libbrotli1 libunistring2 libhogweed6 libgmp10 \
  libssl3 libp11-kit0 libtasn1-6 libkrb5-3 libk5crypto3 libcom-err2 libkrb5support0 \
  libsasl2-2 libffi8 libkeyutils1
sysroot=/sysroot
mkdir -p "$sysroot" /packages
cd /packages
packages=""
for package in "$@" base-files; do packages="$packages $package:$arch"; done
# shellcheck disable=SC2086
apt-get download $packages
for deb in /packages/*.deb; do dpkg-deb -x "$deb" "$sysroot"; done

# A path as a merged-/usr system resolves it: /bin, /sbin and /lib are /usr's.
located() {
  for candidate in "$1" "/usr$1" "$(printf '%s' "$1" | sed 's|^/usr/|/|')"; do
    if [ -e "$sysroot$candidate" ] || [ -L "$sysroot$candidate" ]; then
      real="$candidate"
      hops=0
      while [ -L "$sysroot$real" ]; do
        hops=$((hops + 1))
        [ "$hops" -le 16 ] || { echo "Too many links at $1" >&2; exit 1; }
        target="$(readlink "$sysroot$real")"
        case "$target" in
          /*) real="$target" ;;
          *) real="$(dirname "$real")/$target" ;;
        esac
        [ -e "$sysroot$real" ] || [ -L "$sysroot$real" ] || real="$(located "$real")"
      done
      printf '%s\n' "$real"
      return 0
    fi
  done
  echo "Missing $1 for $arch" >&2
  exit 1
}

copy() {
  mkdir -p "/runtime$(dirname "$2")"
  cp "$sysroot$1" "/runtime$2"
  chmod "$(stat -c %a "$sysroot$1")" "/runtime$2"
}

library() {
  for directory in "/lib/$triple" "/usr/lib/$triple" /lib /usr/lib; do
    if [ -e "$sysroot$directory/$1" ] || [ -L "$sysroot$directory/$1" ]; then
      printf '%s\n' "$directory/$1"
      return 0
    fi
  done
  echo "Missing shared library $1 for $arch" >&2
  exit 1
}

mkdir -p /runtime/usr/bin /runtime/usr/lib/git-core /runtime/usr/local/bin \
  /runtime/bin /runtime/etc /runtime/app/data /runtime/app/motel-data /runtime/home/executor

# Keep GNU utility behavior for volume setup and the Docker release checks.
copied=" "
for executable in /bin/dash /usr/bin/cat /usr/bin/chmod /usr/bin/chown /usr/bin/id /usr/bin/mkdir /usr/bin/rm /usr/bin/stat /usr/bin/git /usr/lib/git-core/git-http-backend /usr/lib/git-core/git-remote-https; do
  copy "$(located "$executable")" "$executable"
  pending="$executable"
  while [ -n "$pending" ]; do
    current="${pending%% *}"
    pending="$(printf '%s' "$pending" | sed 's/^[^ ]* *//')"
    file="$sysroot$(located "$current")"
    interpreter="$(readelf -lW "$file" | sed -n 's/.*\[Requesting program interpreter: \(.*\)\]/\1/p')"
    for needed in $(readelf -dW "$file" | sed -n 's/.*(NEEDED).*\[\(.*\)\]/\1/p'); do
      # The dynamic loader is copied once, at the interpreter path every executable names.
      case "$needed" in ld-linux-*) continue ;; esac
      path="/lib/$triple/$needed"
      case "$copied" in *" $path "*) continue ;; esac
      copied="$copied$path "
      copy "$(located "$(library "$needed")")" "$path"
      pending="${pending:+$pending }$(library "$needed")"
    done
    if [ -n "$interpreter" ]; then
      case "$copied" in
        *" $interpreter "*) ;;
        *) copied="$copied$interpreter "; copy "$(located "$interpreter")" "$interpreter" ;;
      esac
    fi
  done
done

# gosu is static. Git's other required commands are built into the main executable.
copy "$(located /usr/sbin/gosu)" /usr/bin/gosu
ln -s dash /runtime/bin/sh
ln -s ../../bin/git /runtime/usr/lib/git-core/git
ln -s git /runtime/usr/lib/git-core/git-upload-pack
ln -s git /runtime/usr/lib/git-core/git-receive-pack

# Preserve the existing volume identity and root-start/privilege-drop behavior.
printf 'root:x:0:0:root:/root:/bin/sh\nexecutor:x:1000:1000:Executor:/home/executor:/bin/sh\n' > /runtime/etc/passwd
printf 'root:x:0:\nexecutor:x:1000:\n' > /runtime/etc/group
chown 1000:1000 /runtime/app/data /runtime/app/motel-data /runtime/home/executor
chmod 700 /runtime/app/data /runtime/app/motel-data

for package in "$@"; do
  mkdir -p "/runtime/usr/share/doc/$package"
  cp "$sysroot$(located "/usr/share/doc/$package/copyright")" "/runtime/usr/share/doc/$package/copyright"
done
mkdir -p /runtime/usr/share
cp -r "$sysroot/usr/share/common-licenses" /runtime/usr/share/common-licenses
for package in "$@"; do
  dpkg-deb --show --showformat='${Package}\t${Version}\n' /packages/"${package}"_*.deb
done | sort > /runtime/usr/share/runtime-system-packages.txt
