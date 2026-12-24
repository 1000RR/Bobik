#!/bin/bash
# Starts or stops Bobik. "nginx" includes the container with the UI, "server" is the alarm controller.
#   ./startbobik.sh                       starts both, or whichever isn't up yet
#   ./startbobik.sh nginx                 starts just nginx. Without the server the page has the video and says "Alarm Unavailable"
#   ./startbobik.sh server                starts just the server
#   ./startbobik.sh --down [nginx] [server]   stops both, or just the one named. Settings, certificates and saved state stay
DIR=/home/uzun/Development/bobik-containerized # where Bobik is installed. This script can be anywhere

down="" nginx="" server=""
for argument in "$@"; do
    case "$argument" in
        --down) down=1 ;;
        nginx) nginx=1 ;;
        server) server=1 ;;
        *) echo "Usage: $0 [--down] [nginx] [server]"; exit 2 ;;
    esac
done
[ -n "$nginx$server" ] || { nginx=1; server=1; }
cd "$DIR" || exit 1
is_running() { [ "$(docker inspect -f '{{.State.Status}}' "bobik-$1-1" 2> /dev/null)" = running ]; }
is_healthy() { [ "$(docker inspect -f '{{.State.Health.Status}}' "bobik-$1-1" 2> /dev/null)" = healthy ]; }
# without "resolve", nginx looks up the server's address only when it starts, and stops if there is none
finds_server_later() { grep -Eq '^[^#]*controller:8080[^;#]* resolve' nginx/conf/nginx.conf 2> /dev/null; }

if [ -n "$down" ]; then
    if [ -n "$nginx" ] && [ -n "$server" ]; then docker compose down
    elif [ -n "$nginx" ]; then docker compose rm --stop --force nginx frontend
    else docker compose rm --stop --force controller; fi || exit 1
    [ -z "$nginx" ] || echo "nginx is down, so the UI can't be reached"
    [ -z "$server" ] || echo "The server is down, so the alarm is off"
    exit
fi

ok=1
problem() { echo "PROBLEM: $*"; ok=""; }
need_images() { for image; do docker image inspect "$image" > /dev/null 2>&1 || problem "image $image is missing: run ./deploy.sh on the Mac"; done; }
need_files() { for file; do [ -f "$file" ] || problem "$DIR/$file is missing"; done; }

docker compose version > /dev/null 2>&1 || problem "Docker's Compose plugin is missing"
docker info > /dev/null 2>&1 || problem "can't use Docker: is it running, and is $(id -un) in the docker group?"
need_files docker-compose.yaml log-to-file.sh certs/bobik-cert.pem
mkdir -p logs
if [ -n "$nginx" ]; then
    need_images bobik-nginx bobik-frontend
    need_files nginx/conf/nginx.conf frontend/out/index.html
    [ -n "$server" ] || finds_server_later || is_healthy controller ||
        problem "with this nginx.conf, nginx can't start without the server: 'server controller:8080;' needs 'resolve'"
    # the old setup without Docker must not hold the ports
    is_running nginx || for port in 80 443; do
        [ -z "$(ss -Hltn "sport = :$port")" ] || problem "port $port is in use. To see by what: sudo ss -ltnp 'sport = :$port'"
    done
fi
if [ -n "$server" ]; then
    need_images bobik-controller
    need_files controller/server.py controller/config/CORSconfig.json controller/config/serverConfig.json controller/config/alarmProfiles.json
    mkdir -p controller/state
    serial=$(sed -n 's/^BOBIK_SERIAL=//p' .env 2> /dev/null | tail -n 1)
    serial=${serial:-/dev/ttyUSB0}
    [ -c "$serial" ] || problem "no Arduino at $serial. Found: $(ls /dev/ttyUSB* /dev/ttyACM* 2> /dev/null | xargs)"
fi
[ -n "$ok" ] || { echo "Nothing was started"; exit 1; }

# leaves alone what is already up
start() { docker compose up -d --no-build --no-deps --wait --wait-timeout 90 "$1"; }
started_at() { docker inspect -f '{{.State.StartedAt}}' "bobik-$1-1" 2> /dev/null; }
nginx_older_than() { [[ "$(started_at "$1")" > "$(started_at nginx)" ]]; }
start_all() {
    [ -z "$server" ] || start controller || return 1
    [ -z "$nginx" ] || { start frontend && start nginx; } || return 1
    # what came up after nginx may have a new address
    if is_running nginx && { nginx_older_than frontend || { nginx_older_than controller && ! finds_server_later; }; }; then
        docker compose restart --no-deps nginx && start nginx
    fi
}
if start_all; then
    docker compose ps
    if is_running controller; then
        echo "Started. To see the server's log: docker logs -f bobik-controller-1"
    else
        echo "Started without the server: the page has only the video and says \"Alarm Unavailable\". The alarm is off"
    fi
else
    docker compose ps -a
    docker compose logs --tail 30 ${server:+controller} ${nginx:+nginx frontend}
    echo "FAILED: see the log above"
    exit 1
fi
