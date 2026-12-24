#!/bin/bash
# Copies what ./build.sh made to the target with rsync and starts it there. Builds nothing and needs no internet.
#   ./deploy.sh [options] [file]   file: where to install and with which addresses. Default: deploy.conf
#     --check    only shows what is missing
#     --config   also writes the settings: .env, controller/config, and the e-mail settings if SMTP_CONFIG is set
#     --nginx    also writes nginx.conf: nginx/nginx.conf.template, filled in from deploy.conf
# A new target needs both options. Without them, settings there that differ or are missing are only listed.
# Certificates and saved state on the target are never touched.
set -euo pipefail
cd "$(dirname "$0")"
usage() { echo "Usage: $0 [--check] [--config] [--nginx] [deploy.conf]"; exit 2; }
only_check="" with_config="" with_nginx="" file=""
for argument in "$@"; do
    case "$argument" in
        --check) only_check=1 ;;
        --config) with_config=1 ;;
        --nginx) with_nginx=1 ;;
        -*) usage ;;
        *) [ -z "$file" ] || usage; file="$argument" ;;
    esac
done
file="${file:-deploy.conf}"
[ -f "$file" ] || { echo "$file is missing. Copy deploy.conf.example to it and fill it in."; exit 2; }

### Settings

TARGET="" DIR="" DOMAIN="" IP="" CAMERA_URL="" DENON="" SERIAL="" SMTP_CONFIG="" wrong=""
while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"
    case "$line" in "" | "#"*) continue ;; esac
    key="${line%%=*}"
    case "$key" in
        TARGET | DIR | DOMAIN | IP | CAMERA_URL | DENON | SERIAL | SMTP_CONFIG) printf -v "$key" %s "${line#*=}" ;;
        *) wrong="$wrong  - unknown line: $line"$'\n' ;;
    esac
done < "$file"
# these characters also keep the values harmless in the commands below
must_match() { [[ "${!1}" =~ $2 ]] || wrong="$wrong  - $1 is \"${!1}\", but should be $3"$'\n'; }
name='[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?'
must_match TARGET "^([A-Za-z0-9._-]+@)?$name\$" "like pi@bobik.lan"
must_match DIR '^[A-Za-z0-9_/][A-Za-z0-9_./-]*$' "a folder without spaces or ~"
must_match DOMAIN "^$name\$" "like bobik.lan"
must_match IP '^[0-9]{1,3}(\.[0-9]{1,3}){3}$' "like 192.168.1.10"
must_match CAMERA_URL "^(none|https?://$name(:[0-9]+)?(/[A-Za-z0-9._~/?=%&,+-]*)?)\$" "like http://192.168.1.50:8000/, or none"
must_match DENON "^$name\$" "a name or an address"
must_match SERIAL '^/dev/[A-Za-z0-9_/.:+-]+$' "like /dev/ttyUSB0"
case "$CAMERA_URL" in
    *://localhost* | *://127.*) wrong="$wrong  - CAMERA_URL: localhost would be the nginx container. Use host.docker.internal"$'\n' ;;
    *://*/*) ;;
    *://*) CAMERA_URL="$CAMERA_URL/" ;;
esac
# prints the mail server, or what is wrong. Never shows values from the file, as it can hold a password
check_mail='
    const fs = require("fs"), path = require("path"), file = process.argv[1]
    const fail = text => { console.log(text); process.exit(1) }
    const read = name => {
        if (!fs.existsSync(name)) fail("there is no file " + name)
        try { return Object(JSON.parse(fs.readFileSync(name, "utf8"))) } catch { fail(name + " is not valid JSON") }
    }
    const config = read(file), { method = "smtp", host, port, security = "starttls" } = config
    if (!["gmail", "smtp"].includes(method)) fail("\"method\" must be gmail or smtp")
    if (!config.from) fail("\"from\" is missing")
    if (![config.to, config.cc, config.bcc].some(list => list?.length)) fail("no recipients in \"to\", \"cc\" or \"bcc\"")
    if (method === "gmail") {
        if (!read(path.join(path.dirname(file), "gmail-token.json")).refresh_token) fail("gmail-token.json has no refresh_token")
        console.log("https://gmail.googleapis.com/")
    } else {
        if (!/^[A-Za-z0-9.-]+$/.test(host) || !/^[0-9]+$/.test(port)) fail("\"host\" or \"port\" is missing or wrong")
        if (!["starttls", "ssl", "none"].includes(security)) fail("\"security\" must be starttls, ssl or none")
        console.log((security === "ssl" ? "smtps" : "smtp") + "://" + host + ":" + port + "/")
    }'
mail_server=""
SMTP_CONFIG="${SMTP_CONFIG/#\~\//$HOME/}"
if [ -n "$SMTP_CONFIG" ]; then
    command -v node > /dev/null || { echo "Node.js is missing on this computer: https://nodejs.org"; exit 3; }
    mail_server="$(node -e "$check_mail" "$SMTP_CONFIG")" || wrong="$wrong  - SMTP_CONFIG: $mail_server"$'\n'
fi
[ -z "$wrong" ] || { printf 'Please correct %s:\n%s' "$file" "$wrong"; exit 2; }

IMAGES="bobik-nginx bobik-frontend bobik-controller"
BUILT=frontend/out/_next/BUILD_ID # the last file that build.sh writes
SOURCES="frontend/app frontend/public frontend/package.json frontend/package-lock.json frontend/tsconfig.json
    frontend/next.config.ts frontend/postcss.config.mjs frontend/tailwind.config.ts
    frontend/Dockerfile frontend/static-server.conf nginx/Dockerfile controller/Dockerfile controller/requirements.txt"
CODE="controller/*.py controller/get-cert-expiry.sh controller/plugins controller/sounds"

# all steps share one connection, so that a password is asked for only once
SSH="ssh -o ControlMaster=auto -o ControlPath=~/.ssh/bobik-%C -o ControlPersist=60"
# always in sh: the login shell there may be zsh, which stops at a pattern without matches.
# The braces make sh read everything first, so that no command can take the rest as its input
on_target() { printf '{\ncd %s || exit\n%s\n} < /dev/null\n' "$DIR" "$1" | $SSH "$TARGET" sh -s; }
# overwritten files are kept as *.bak
copy() { rsync -rci --backup --suffix=.bak -e "$SSH" "$@"; }

### What is missing? Changes nothing. Lines starting with "!" stop the installation, those with "?" don't

check_target() {
    $SSH "$TARGET" "sh -s -- '$DIR' '$IP' '$CAMERA_URL' '$DENON' '$SERIAL' '$with_config' '$with_nginx' '$mail_server'" << 'EOF'
dir=$1 ip=$2 camera=$3 denon=$4 serial=$5 with_config=$6 with_nginx=$7 mail_server=$8
has() { command -v "$1" > /dev/null 2>&1; }

[ "$(uname -s)" = Linux ] || echo "! Linux: this is $(uname -s)"
has rsync || echo "! rsync: sudo apt install rsync"
find / -maxdepth 0 -newermt 2020-01-01 > /dev/null 2>&1 || echo "! GNU find: install findutils"
if ! has docker; then
    echo "! Docker with the Compose plugin: https://docs.docker.com/engine/install/"
else
    version=$(docker compose version --short 2> /dev/null) || version=""
    version=${version#v}
    if [ -z "$version" ]; then
        echo "! Docker's Compose plugin: https://docs.docker.com/compose/install/linux/"
    elif [ "$(printf '%s\n' 2.17.0 "$version" | sort -V | head -n 1)" != 2.17.0 ]; then
        echo "! a newer Docker Compose: 2.17 or later is needed, this is $version"
    fi
    if problem=$(docker info 2>&1 > /dev/null) && arch=$(docker version -f '{{.Server.Arch}}'); then
        case $arch in
            amd64 | arm64) echo "platform linux/$arch" ;;
            arm) echo "platform linux/arm/v7" ;;
            *) echo "! a supported processor: this is $arch" ;;
        esac
        has systemctl && ! systemctl is-enabled -q docker 2> /dev/null &&
            echo "? Docker doesn't start by itself after a power cut: sudo systemctl enable docker"
        running=$(docker ps -q --filter name=^bobik-nginx-1$)
        if [ -z "$running" ] && has ss; then
            for port in 80 443; do
                [ -z "$(ss -Hltn "sport = :$port")" ] || echo "! port $port: another program uses it, such as a web server outside Docker"
            done
        fi
        free=$(df -Pk "$(docker info -f '{{.DockerRootDir}}')" 2> /dev/null | awk 'NR == 2 { print int($4 / 1024) }')
        [ "${free:-9999}" -ge 1000 ] || echo "? little free space for Docker's images: $free MB"
    else
        case $problem in
            *"permission denied"*) echo "! permission to use Docker: sudo usermod -aG docker $(id -un), then log out and in again" ;;
            *) echo "! a running Docker: sudo systemctl enable --now docker" ;;
        esac
    fi
fi

[ -c "$serial" ] || echo "! the Arduino at $serial: is it plugged in? Found: $(ls -d /dev/serial/by-id/* /dev/ttyUSB* /dev/ttyACM* 2> /dev/null | tr '\n' ' ')"
[ -d /dev/snd ] || echo "! a sound device (/dev/snd)"
[ -e /etc/localtime ] || echo "! the time zone (/etc/localtime): sudo timedatectl set-timezone Europe/Berlin, for example"
case " $(hostname -I 2> /dev/null) " in "  " | *" $ip "*) ;; *) echo "? IP=$ip isn't an address of this machine" ;; esac

has curl || echo "? no curl, so it wasn't checked whether the camera, the receiver and the mail server answer"
# "getent hosts" would fail for an address without a name
# a web server that can't look up the camera's name doesn't start at all
reaches() { ! has curl || [ "$(curl -sk -m 3 -o /dev/null -w '%{http_code}' "$1")" != 000 ]; }
if [ "$camera" != none ]; then
    host=${camera#*://} host=${host%%/*} host=${host%%:*}
    if [ "$host" = host.docker.internal ]; then
        reaches "$(echo "$camera" | sed "s/host\.docker\.internal/$ip/")" || echo "? the camera doesn't answer at $camera"
    elif ! getent ahosts "$host" > /dev/null; then
        echo "! the camera: the name $host is unknown here"
    else
        reaches "$camera" || echo "? the camera doesn't answer at $camera"
    fi
fi
if ! getent ahosts "$denon" > /dev/null; then
    echo "? the Denon receiver: the name $denon is unknown here. Alarms stay silent without it"
else
    reaches "http://$denon/" || echo "? the Denon receiver doesn't answer at $denon. Alarms stay silent without it"
fi

[ ! -d "$dir" ] || [ -w "$dir" ] || echo "! permission to write to $dir"
cd "$dir" 2> /dev/null || cd /var/empty 2> /dev/null || cd /proc
if [ -z "$with_config" ]; then
    for json in CORSconfig.json serverConfig.json alarmProfiles.json; do
        [ -f "controller/config/$json" ] || echo "! $dir/controller/config/$json: use --config to copy it"
    done
    [ -f .env ] || echo "? there is no $dir/.env, so the defaults in docker-compose.yaml apply. Use --config to make it from deploy.conf"
fi
[ -n "$with_nginx" ] || [ -f nginx/conf/nginx.conf ] ||
    echo "! $dir/nginx/conf/nginx.conf: use --nginx to make it from the template, or copy your own there"
needed="bobik-cert.pem"
# another nginx.conf may use other names
[ -z "$with_nginx" ] && [ -f nginx/conf/nginx.conf ] || needed="$needed bobik-key.pem bobik-client-ca.pem"
for pem in $needed; do
    [ -f "certs/$pem" ] || echo "! $dir/certs/$pem: copy it there yourself, this script never does"
done
[ "$(stat -c %u controller/state 2> /dev/null)" != 0 ] || [ "$(id -u)" = 0 ] ||
    echo "! permission to save the alarm's state: sudo chown -R $(id -u):$(id -g) $dir/controller/state"
if [ -n "$mail_server" ]; then
    if has curl; then
        curl -sk -m 5 -o /dev/null "$mail_server" < /dev/null
        case $? in 5 | 6 | 7 | 28) echo "? no connection to the mail server $mail_server, so no e-mails are sent. Internet access may be missing" ;; esac
    fi
elif [ ! -f controller/config/smtp-config.json ]; then
    echo "? no e-mail settings: SMTP_CONFIG is empty and there is no controller/config/smtp-config.json"
fi
if [ -n "$mail_server" ] && [ -z "$with_config" ] && [ ! -f controller/config/smtp-config.json ]; then
    echo "? no e-mail settings on the target: use --config to copy those from SMTP_CONFIG"
fi
EOF
}

resolve() { # to IPv4 addresses
    if command -v getent > /dev/null; then getent ahostsv4 "$1" | awk '{ print $1 }'
    else dscacheutil -q host -a name "$1" | awk '/^ip_address/ { print $2 }'; fi
}

echo "Checking $TARGET"
here=""
docker info > /dev/null 2>&1 || here="$here! a running Docker on this computer: start Docker Desktop"$'\n'
$SSH -o ConnectTimeout=10 "$TARGET" true || { echo "Can't log in to $TARGET. Is it on, and is TARGET in $file right?"; exit 3; }
found="$here$(check_target)"
resolve "$DOMAIN" | grep -qxF "$IP" || found="$found"$'\n'"? this computer doesn't find $DOMAIN at $IP: check the router's or DNS server's entry"
if certificate="$(on_target "cat certs/bobik-cert.pem" 2> /dev/null)"; then
    if ! openssl x509 -noout <<< "$certificate" 2> /dev/null; then
        found="$found"$'\n'"! a valid certificate: certs/bobik-cert.pem isn't a PEM certificate"
    else
        openssl x509 -noout -checkend 0 <<< "$certificate" > /dev/null || found="$found"$'\n'"? certs/bobik-cert.pem has expired"
        case "$(openssl x509 -noout -checkhost "$DOMAIN" <<< "$certificate" 2>&1)" in
            *"does match"*) ;;
            *) found="$found"$'\n'"? certs/bobik-cert.pem isn't for $DOMAIN, so browsers will warn" ;;
        esac
    fi
fi

# is there a build, for the target's processor, and is it newer than its sources?
platform="$(sed -n 's/^platform //p' <<< "$found")"
build="./build.sh --target ${platform:-PLATFORM}"
architecture="${platform#linux/}"
if [ -z "$here" ]; then
    if ! built="$(docker image inspect -f '{{.Architecture}}' $IMAGES 2> /dev/null)"; then
        found="$found"$'\n'"! the images on this computer: run $build"
    elif [ -n "$platform" ] && grep -qvxF "${architecture%/*}" <<< "$built"; then
        found="$found"$'\n'"! images for $platform, as those on this computer are for another processor: run $build"
    fi
fi
if [ ! -f "$BUILT" ]; then
    found="$found"$'\n'"! the built UI in frontend/out: run $build"
elif changed="$(find $SOURCES -type f ! -name .DS_Store -newer "$BUILT")" && [ -n "$changed" ]; then
    found="$found"$'\n'"? changed since the last build, so the target gets the older version (to build: $build): $(echo $changed)"
fi

if grep -q '^?' <<< "$found"; then echo "Worth a look:"; sed -n 's/^?/  -/p' <<< "$found"; fi
if grep -q '^!' <<< "$found"; then
    echo "MISSING, so nothing was changed:"; sed -n 's/^!/  -/p' <<< "$found"
    exit 3
fi
[ -z "$only_check" ] || { echo "Nothing required is missing"; exit; }

### Copy

$SSH "$TARGET" "mkdir -p $DIR/frontend/out $DIR/controller/config $DIR/controller/state $DIR/nginx/conf $DIR/logs"
# the history also shows changes that add no layer, such as another start command
fingerprint() { echo "docker image inspect -f '{{.Created}} {{.RootFS.Layers}}' $1 && docker history --no-trunc --format '{{.CreatedBy}}' $1"; }
changed=""
for image in $IMAGES; do
    if [ "$(eval "$(fingerprint $image)")" != "$(on_target "{ $(fingerprint $image); } 2> /dev/null || true")" ]; then
        changed="$changed $image"
    fi
done
if [ -n "$changed" ]; then
    echo "Sending$changed"
    docker save $changed | gzip -1 | $SSH "$TARGET" "docker load"
else
    echo "The target already has these images"
fi

copy docker-compose.yaml DOCKER.md log-to-file.sh "$TARGET:$DIR/"
on_target "chmod a+rx log-to-file.sh"

rsync -rc --delete-after -e "$SSH" frontend/out/ "$TARGET:$DIR/frontend/out/"
on_target "chmod -R a+rX frontend/out" # the web server runs as another user
echo "UI copied"

# loaded only when the controller starts
code="$(copy --exclude __pycache__ --exclude .DS_Store --exclude "*.bak" \
    $CODE "$TARGET:$DIR/controller/")"
on_target "chmod -R a+rX $CODE" # the controller may run as another user too
[ -z "$code" ] || printf 'Controller code copied:\n%s\n' "$code"

filled="$(mktemp -d)"
trap 'rm -rf "$filled"' EXIT
# In a worktree the settings are links to the main checkout, and rsync skips links. So it gets copies
mkdir "$filled/config"
for file in controller/config/*; do
    case "${file##*/}" in smtp-config.json | gmail-token.json | client_secret* | *.bak) ;; *) cp -p "$file" "$filled/config/" ;; esac
done
config=("$filled/config/" "$TARGET:$DIR/controller/config/")
if [ -n "$with_config" ]; then
    copy "${config[@]}"
else
    different="$(copy --dry-run "${config[@]}")"
    [ -z "$different" ] ||
        printf 'NOT copied, as these differ or are missing on the target (use --config to copy them):\n%s\n' "$different"
fi

text="$(< nginx/nginx.conf.template)"
text=${text//@DOMAIN@/"$DOMAIN"}
text=${text//@IP@/"$IP"}
if [ "$CAMERA_URL" = none ]; then
    text=${text//proxy_pass @CAMERA_URL@;/return 404;}
else
    text=${text//@CAMERA_URL@/"$CAMERA_URL"}
fi
printf '%s\n' "$text" > "$filled/nginx.conf"
if [ -n "$with_nginx" ]; then
    copy "$filled/nginx.conf" "$TARGET:$DIR/nginx/conf/"
elif [ -n "$(copy --dry-run "$filled/nginx.conf" "$TARGET:$DIR/nginx/conf/")" ]; then
    echo "NOT copied: nginx.conf on the target differs from the template, so DOMAIN, IP and CAMERA_URL there may be others (use --nginx to replace it)"
fi

if [ -n "$SMTP_CONFIG" ]; then
    mkdir "$filled/mail"
    ( # readable only by the owner, also on the target
        umask 077
        cat "$SMTP_CONFIG" > "$filled/mail/smtp-config.json"
        case "$mail_server" in https:*) cat "$(dirname "$SMTP_CONFIG")/gmail-token.json" > "$filled/mail/gmail-token.json" ;; esac
    )
    mail=("$filled/mail/" "$TARGET:$DIR/controller/config/")
    if [ -n "$with_config" ]; then
        copy "${mail[@]}"
    else
        [ -z "$(copy --dry-run "${mail[@]}")" ] ||
            echo "NOT copied: the e-mail settings on the target aren't those from SMTP_CONFIG (use --config to copy them)"
    fi
fi

# .env holds the settings for docker-compose.yaml. Other lines in it stay
on_target "
    [ \$(stat -c %u controller/state) != 0 ] || chown -R 1000:1000 controller/state
    # the controller runs as the owner of its state
    owner=\$(stat -c %u:%g controller/state)
    [ \$(stat -c %u logs) = \${owner%:*} ] || chown \$owner logs 2> /dev/null ||
        echo \"The controller can't write to logs: sudo chown \$owner $DIR/logs\"
    for private in controller/config/smtp-config.json* controller/config/gmail-token.json*; do
        [ -f \$private ] || continue
        [ \$(stat -c %u \$private) = \${owner%:*} ] || chown \$owner \$private 2> /dev/null ||
            { [ -n \"\$(find \$private -perm -004)\" ] || echo \"The controller can't read \$private: sudo chown \$owner \$private\"; continue; }
        chmod 600 \$private
    done
    settings=\"BOBIK_SERIAL=$SERIAL
BOBIK_SERIAL_GID=\$(stat -Lc %g $SERIAL)
BOBIK_SOUND_GID=\$(stat -c %g /dev/snd/* | sort -n | tail -n 1)
BOBIK_UID=\${owner%:*}
BOBIK_GID=\${owner#*:}
BOBIK_DENON=$DENON
BOBIK_ORIGINS=https://$DOMAIN https://$IP\"
    if [ -z '$with_config' ]; then
        different=\$(echo \"\$settings\" | while read -r line; do grep -qxF \"\$line\" .env 2> /dev/null || echo \"  \$line\"; done)
        [ -z \"\$different\" ] ||
            printf 'NOT changed: .env on the target is missing or has other values than these (use --config to write them):\n%s\n' \"\$different\"
        exit 0
    fi
    { grep -vE '^BOBIK_(SERIAL|SERIAL_GID|SOUND_GID|UID|GID|DENON|ORIGINS)=' .env 2> /dev/null; echo \"\$settings\"; } > .env.new
    if cmp -s .env.new .env; then rm .env.new; else
        [ ! -f .env ] || cp .env .env.bak
        mv .env.new .env && echo 'Settings in .env updated'
    fi"

### Start

# Changed files have to be loaded, also those from an earlier try that was cut off before this point.
# Without any, whatever is running and up to date is left alone.
newer="$code$(on_target "started=\$(docker inspect -f '{{.State.StartedAt}}' bobik-controller-1 2> /dev/null) || exit 0
    find $CODE controller/config nginx/conf log-to-file.sh -type f -newermt \"\$started\"")"
if ! on_target "docker compose up -d --no-build ${newer:+--force-recreate} --wait --wait-timeout 90"; then
    on_target "docker compose ps -a; docker compose logs --tail 20"
    echo "FAILED: not everything is running on the target, so the alarm may be off"
    exit 1
fi
# the previous images of this project only
on_target "docker image prune -f --filter label=com.docker.compose.project=bobik > /dev/null; docker compose ps"
