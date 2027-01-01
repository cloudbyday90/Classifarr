#!/bin/sh
# Classifarr - Copyright (C) 2024-2027 Classifarr Contributors - GPL-3.0
# Runs once on the remote machine: installs the given Node and npm versions and creates the Git store.
# Arguments: Node version, npm version, address of the public repository.
set -eu
folder="$HOME/.classifarr-checks"
tools="$folder/node-$1-npm-$2"
mkdir -p "$folder"
cd "$folder"

if [ ! -x "$tools/bin/node" ]; then
  case "$(uname -m)" in x86_64) machine=x64 ;; aarch64) machine=arm64 ;; *) echo "Unknown processor $(uname -m)" >&2; exit 1 ;; esac
  name="node-v$1-linux-$machine"
  rm -rf download && mkdir download && cd download
  curl -fsS --retry 3 -O "https://nodejs.org/dist/v$1/$name.tar.gz" -O "https://nodejs.org/dist/v$1/SHASUMS256.txt"
  grep " $name.tar.gz\$" SHASUMS256.txt | sha256sum --check --quiet
  tar -xzf "$name.tar.gz"
  PATH="$PWD/$name/bin:$PATH" npm install --global --no-audit --no-fund "npm@$2"
  cd "$folder"
  rm -rf "$tools"
  mv "download/$name" "$tools"
  rm -rf download
fi

# The public history comes from its own server, so that only changes travel from the computer.
if [ ! -d store.git ]; then
  rm -rf store.new
  git clone --quiet --bare "$3" store.new || git init --quiet --bare store.new
  mv store.new store.git
fi
