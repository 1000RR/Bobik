#!/bin/sh
# Runs a command in its container and writes its output and errors to logs/NAME.log, next to docker-compose.yaml.
# They also still go to Docker's own log, but that is deleted together with the container.
#   log-to-file.sh [--time] NAME COMMAND...     --time: put the time before each line
stamp=""
[ "$1" != --time ] || { stamp=1; shift; }
file="/logs/$1.log"
shift
max=10000000 # bytes. Two older files are kept: NAME.log.1 and NAME.log.2

write() {
    touch "$file" 2> /dev/null || echo "Can't write to logs/${file##*/}: is the logs folder writable for user $(id -u)?"
    size=$(wc -c 2> /dev/null < "$file") || size=0
    while IFS= read -r line || [ -n "$line" ]; do
        printf '%s\n' "$line"
        [ -z "$stamp" ] || line="$(date '+%Y/%m/%d %H:%M:%S') $line"
        if [ "$size" -ge "$max" ]; then
            [ ! -f "$file.1" ] || mv -f "$file.1" "$file.2"
            mv -f "$file" "$file.1"
            size=0
        fi 2> /dev/null
        # a full disk must not stop the alarm
        { printf '%s\n' "$line" >> "$file"; } 2> /dev/null
        size=$((size + ${#line} + 1))
    done
}

pipe=/tmp/log-to-file
rm -f "$pipe"
mkfifo "$pipe" || exec "$@"
write < "$pipe" &
writer=$!
"$@" > "$pipe" 2>&1 &
app=$!
# this script gets Docker's signals, so that the last lines are still written after the command has ended
trap 'kill -TERM $app' TERM INT
trap 'kill -QUIT $app' QUIT
trap 'kill -HUP $app' HUP
code=0
while kill -0 $app 2> /dev/null; do
    wait $app
    code=$?
done
# something the command started, such as a sound, may still hold the pipe open
{ sleep 2; kill $writer; } 2> /dev/null &
wait $writer
exit $code
