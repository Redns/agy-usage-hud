#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
DEST="${USAGE_HUD_DEST:-$HOME/.gemini/config/plugins/usage-hud}"
DEFAULT_NODE_DIR="$HOME/.local/share/agy-usage-hud/node"
NODE_DIR="${USAGE_HUD_NODE_DIR:-$DEFAULT_NODE_DIR}"
NODE_DIR="$(realpath -m -- "$NODE_DIR")"
MANAGED_NODE="$NODE_DIR/bin/node"
NODE_MARKER="$NODE_DIR/.agy-usage-hud-node"
NODE_BIN="${NODE_BIN:-}"
NODE_TARBALL=""
INSTALL_NODE=0
CHECK=0
UNINSTALL=0
PURGE_NODE=0
options=()

log() { printf '[AGY UsageHUD] %s\n' "$*"; }
die() { log "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
AGY UsageHUD - Ubuntu per-user deployment

Usage: bash sync.sh [--lang zh-CN] [--backup] [--dest <dir>]
       bash sync.sh --check [--dest <dir>]
       bash sync.sh --uninstall [--dest <dir>] [--purge-node]

Install options:
  --lang <locale>         en, zh-CN or pt-BR
  --backup                Keep a copy of the previous installation
  --dest <dir>            Override ~/.gemini/config/plugins/usage-hud
  --node-bin <file>       Use a specific Node.js 22+ executable
  --node-tarball <file>   Install Node.js from a local official Linux archive
  --install-node         Download and refresh portable Node.js
  --use-path-node        Keep 'node' in deployed manifests
  --no-verify             Skip the installation smoke test

Environment: USAGE_HUD_DEST, USAGE_HUD_NODE_DIR, NODE_BIN, NODE_VERSION, NODE_MIRROR
Node.js 22 LTS is downloaded under ~/.local if needed.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dest|--lang|--node-bin|--node-tarball)
      [[ $# -ge 2 && -n "$2" && "$2" != --* ]] || die "$1 requires a value."
      case "$1" in
        --dest) DEST="$2" ;;
        --lang)
          case "${2,,}" in
            en|en[-_]*) options+=(--lang en) ;;
            zh|zh[-_]*) options+=(--lang zh-CN) ;;
            pt|pt[-_]*) options+=(--lang pt-BR) ;;
            *) die 'Use en, zh-CN or pt-BR for --lang.' ;;
          esac
          ;;
        --node-bin) NODE_BIN="$2" ;;
        --node-tarball) NODE_TARBALL="$2"; INSTALL_NODE=1 ;;
      esac
      shift
      ;;
    --install-node) INSTALL_NODE=1 ;;
    --check) CHECK=1; options+=(--check) ;;
    --uninstall) UNINSTALL=1; options+=(--uninstall) ;;
    --purge-node) PURGE_NODE=1 ;;
    --use-path-node|--backup|--no-verify) options+=("$1") ;;
    -h|--help) usage; exit 0 ;;
    *) die "Unknown option $1. Use --help for usage." ;;
  esac
  shift
done

if (( CHECK && UNINSTALL )); then die 'Choose either --check or --uninstall.'; fi
if (( PURGE_NODE && ! UNINSTALL )); then die '--purge-node requires --uninstall.'; fi
if (( INSTALL_NODE && (CHECK || UNINSTALL) )); then die 'Node.js installation options require an install or update.'; fi

valid_node() {
  [[ -x "$1" ]] || return 1
  local version
  version="$("$1" --version 2>/dev/null)" || return 1
  [[ "$version" =~ ^v([0-9]+)\. ]] && (( BASH_REMATCH[1] >= 22 ))
}

find_node() {
  local candidate
  if [[ -n "$NODE_BIN" ]]; then
    valid_node "$NODE_BIN" || return 1
    realpath -- "$NODE_BIN"
    return
  fi
  for candidate in "$(type -P node || true)" "$MANAGED_NODE" "$HOME/.local/bin/node" "$HOME/.volta/bin/node"; do
    if valid_node "$candidate"; then realpath -- "$candidate"; return; fi
  done

  local candidates=(
    "${NVM_DIR:-$HOME/.nvm}"/versions/node/v*/bin/node
    "$HOME"/.local/share/fnm/node-versions/v*/installation/bin/node
    "$HOME"/.fnm/node-versions/v*/installation/bin/node
    "$HOME"/.local/share/mise/installs/node/*/bin/node
    "$HOME"/.asdf/installs/nodejs/*/bin/node
    "$HOME"/.volta/tools/image/node/*/bin/node
    "$HOME"/{miniconda3,anaconda3,miniforge3}/bin/node
  )
  while IFS= read -r candidate; do
    if valid_node "$candidate"; then realpath -- "$candidate"; return; fi
  done < <(printf '%s\n' "${candidates[@]}" | sort -rV)
  return 1
}

download() {
  if command -v curl >/dev/null; then
    curl -fsSL --retry 2 --connect-timeout 15 --max-time 180 -o "$2" "$1"
  elif command -v wget >/dev/null; then
    wget --timeout=30 --tries=3 -q -O "$2" "$1"
  else
    die 'Install curl or wget, or pass an official Node.js archive with --node-tarball.'
  fi
}

legacy_node() {
  [[ "$NODE_DIR" == "$DEFAULT_NODE_DIR" && -f "$NODE_DIR/LICENSE" && -f "$MANAGED_NODE" ]]
}

install_node() {
  if [[ -e "$MANAGED_NODE" || -L "$MANAGED_NODE" ]]; then
    [[ -f "$NODE_MARKER" ]] || legacy_node ||
      die "An unmanaged node already exists at $MANAGED_NODE. Use --node-bin or set USAGE_HUD_NODE_DIR."
  fi

  local work staging='' archive arch release mirror ext filename checksum version entry
  work="$(mktemp -d)"
  # The EXIT trap also runs when an error or download failure aborts the script.
  trap 'rm -rf -- "$work"; if [[ -n "$staging" ]]; then rm -f -- "$staging"; fi' EXIT
  if [[ -n "$NODE_TARBALL" ]]; then
    archive="$(realpath -e -- "$NODE_TARBALL")"
  else
    case "$(uname -m)" in
      x86_64|amd64) arch=x64 ;;
      aarch64|arm64) arch=arm64 ;;
      *) die 'Automatic download supports Ubuntu x64 and arm64. Use --node-bin or --node-tarball.' ;;
    esac
    release="${NODE_VERSION:-latest-v22.x}"
    [[ "$release" == latest-v22.x || "$release" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] ||
      die 'NODE_VERSION must be a Node.js release such as v22.22.2.'
    mirror="${NODE_MIRROR:-https://nodejs.org/dist}"
    mirror="${mirror%/}"
    ext=tar.gz
    if command -v xz >/dev/null; then ext=tar.xz; fi
    log "Downloading portable Node.js ($arch)..."
    download "$mirror/$release/SHASUMS256.txt" "$work/SHASUMS256.txt"
    local listed_hash listed_name
    checksum=''
    local archive_pattern="^node-(v[0-9]+\.[0-9]+\.[0-9]+)-linux-$arch\.${ext//./\\.}$"
    while read -r listed_hash listed_name; do
      listed_name="${listed_name%$'\r'}"
      listed_name="${listed_name#\*}"
      if [[ "$listed_hash" =~ ^[[:xdigit:]]{64}$ && "$listed_name" =~ $archive_pattern ]]; then
        checksum="$listed_hash"
        filename="$listed_name"
        version="${BASH_REMATCH[1]}"
        break
      fi
    done < "$work/SHASUMS256.txt"
    [[ -n "$checksum" ]] || die "Node.js checksums do not list a Linux $arch archive."
    archive="$work/$filename"
    download "$mirror/$version/$filename" "$archive"
    (cd -- "$work" && printf '%s  %s\n' "$checksum" "$filename" | sha256sum -c -)
  fi

  # Only extract the runtime binary, using a fixed path in the staging directory.
  tar -tf "$archive" > "$work/entries"
  local entries=()
  while IFS= read -r entry; do
    if [[ "$entry" =~ ^node-v[0-9]+\.[0-9]+\.[0-9]+-linux-[a-z0-9]+/bin/node$ ]]; then
      entries+=("$entry")
    fi
  done < "$work/entries"
  [[ "${#entries[@]}" -eq 1 ]] || die 'Expected an official Node.js Linux archive containing bin/node.'
  tar -xOf "$archive" -- "${entries[0]}" > "$work/node"
  chmod 755 "$work/node"
  valid_node "$work/node" || die 'The archive must contain Node.js 22+ for this Linux architecture.'

  mkdir -p -- "$NODE_DIR/bin"
  staging="$(mktemp "$NODE_DIR/bin/.node.XXXXXX")"
  install -m 755 -- "$work/node" "$staging"
  mv -fT -- "$staging" "$MANAGED_NODE"
  printf 'AGY UsageHUD portable Node.js\n' > "$NODE_MARKER"
  rm -rf -- "$work"
  trap - EXIT
}

if [[ "$UNINSTALL" -eq 1 && ! -e "$DEST" && ! -L "$DEST" ]]; then
  log "UsageHUD is not installed at $DEST."
else
  if (( INSTALL_NODE )); then
    install_node
    resolved="$MANAGED_NODE"
  elif ! resolved="$(find_node)"; then
    [[ -z "$NODE_BIN" ]] || die "Node.js 22+ required: $NODE_BIN"
    if (( CHECK || UNINSTALL )); then
      die 'Node.js 22+ unavailable. Use --node-bin to specify an existing executable.'
    fi
    install_node
    resolved="$MANAGED_NODE"
  fi
  "$resolved" "$SCRIPT_DIR/deploy-plugin.mjs" --dest "$(realpath -ms -- "$DEST")" "${options[@]}"
fi

if (( PURGE_NODE )) && { [[ -f "$NODE_MARKER" ]] || legacy_node; }; then
  rm -f -- "$MANAGED_NODE" "$NODE_MARKER"
  link="$HOME/.local/bin/node"
  if [[ -L "$link" && "$(readlink -- "$link")" == "$MANAGED_NODE" ]]; then rm -f -- "$link"; fi
  log "Removed portable Node.js from $NODE_DIR."
fi
