#!/bin/bash
# Builds the images and the UI on this Mac. ./deploy.sh then installs them. Only this step needs the internet.
#   ./build.sh --target linux/arm64    Raspberry Pi with a 64-bit system
#   ./build.sh --target linux/amd64    PC with an Intel or AMD processor
#   ./build.sh --target linux/arm/v7   Raspberry Pi with a 32-bit system
#   ./build.sh --target mac/arm64      Mac with Apple silicon (M1 or later)
#   ./build.sh --target mac/x86-64     Mac with an Intel processor
# Docker Desktop on a Mac runs Linux containers, so the Mac targets make Linux images for the Mac's processor.
set -euo pipefail
cd "$(dirname "$0")"
case "$#$*" in
    "2--target linux/arm64" | "2--target linux/amd64" | "2--target linux/arm/v7") platform="$2" ;;
    "2--target mac/arm64") platform=linux/arm64 ;;
    "2--target mac/x86-64") platform=linux/amd64 ;;
    *)
        echo "Usage: $0 --target followed by one of:"
        echo "  linux/arm64    Raspberry Pi with a 64-bit system"
        echo "  linux/amd64    PC with an Intel or AMD processor"
        echo "  linux/arm/v7   Raspberry Pi with a 32-bit system"
        echo "  mac/arm64      Mac with Apple silicon (M1 or later)"
        echo "  mac/x86-64     Mac with an Intel processor"
        exit 2 ;;
esac
docker info > /dev/null 2>&1 || { echo "Docker isn't running on this computer: start Docker Desktop"; exit 3; }
command -v npm > /dev/null || { echo "npm is missing on this computer: https://nodejs.org"; exit 3; }

DOCKER_DEFAULT_PLATFORM="$platform" docker compose build # only Python, nginx and tools, so this rarely changes

# last, as deploy.sh takes the UI's age for the age of the whole build
[ -d frontend/node_modules ] || (cd frontend && npm ci)
(cd frontend && npm run build-static)
echo "Built for $2"
case "$2" in
    # Docker Desktop can't pass on the Arduino or the sound device, which the controller needs
    mac/*) echo "To start nginx and the UI on this Mac: docker compose up -d --no-build --no-deps --wait frontend nginx" ;;
    *) echo "To install it: ./deploy.sh" ;;
esac
echo "Build $(tail -n 1 BUILD_IDS)" # npm run build-static adds a line with the hash and time for each build
