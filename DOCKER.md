# Running Bobik with Docker Compose

Three containers: `nginx` (the only one reachable from the network, does TLS and client certificates),
`frontend` and `controller`. The images hold only nginx, Python and the tools. The code and everything
private or editable stay in these folders, which are mounted. All but the code are kept out of git:

| Folder | Contents |
| --- | --- |
| `certs/` | `bobik-cert.pem`, its key, the client CA certificate. Not the CA's private key: that belongs on another machine |
| `nginx/conf/` | `nginx.conf`, your own or made from the template |
| `controller/config/` | alarm profiles, CORS list, server config, `smtp-config.json`, `gmail-token.json` |
| `controller/` | the controller's code |
| `frontend/out/` | the UI, made by `./build.sh` |
| `controller/state/` | written by the controller: armed state, selected e-mail profile, past events (`events.db`) |

The controller gets to see only `bobik-cert.pem` from `certs/`, to show when it expires.

## Setup on a new machine

Any Linux machine with Docker works, such as a Raspberry Pi. It needs no internet, except for sending e-mails.

1. On the Mac, copy `deploy.conf.example` to `deploy.conf` and fill in the machine's login, folder, domain name,
   IP address, and the camera, receiver, Arduino and e-mail settings. Keep it private.
2. `./build.sh --target linux/arm64` builds the images and the UI on the Mac. `linux/arm64` is a Raspberry Pi with a
   64-bit system. The others are `linux/amd64` (PC with Intel or AMD) and `linux/arm/v7` (Raspberry Pi, 32-bit).
   `mac/arm64` (M1 or later) and `mac/x86-64` (Intel) are for running nginx and the UI on a Mac, see below.
3. `./deploy.sh --check --config --nginx` lists everything missing on the machine at once, with how to fix it: Docker, rsync,
   permissions, devices, certificates, ports in use. It changes nothing. Whatever is under "Worth a look",
   such as a camera that doesn't answer, doesn't stop the installation.
4. Put the certificates into `certs/` on the machine, in the folder that is `DIR` in `deploy.conf`:
   `bobik-cert.pem`, `bobik-key.pem` and `bobik-client-ca.pem`.
5. If an old setup without Docker runs there, stop its controller and nginx: the serial port and ports 80 and 443
   can be used only once.
6. `./deploy.sh --config --nginx`. The options also write the settings, which a plain `./deploy.sh` never does:
   `--config` writes `.env`, `controller/config/` and the e-mail settings (`SMTP_CONFIG`), `--nginx` makes `nginx.conf`
   from `nginx/nginx.conf.template`. Leave out `--nginx` if you put your own `nginx.conf` there.

For more machines, make one file each: `./deploy.sh garage.conf`.

With your own `nginx/conf/nginx.conf`:

- certificate paths start with `/certs/`, included files with `/etc/nginx/bobik/` (that is `nginx/conf/`)
- `localhost` means the nginx container itself. For something running on the machine, such as the
  video stream, use `host.docker.internal`; it must then listen on more than 127.0.0.1
- so that nginx also starts without the controller, and the page then shows the video and "Alarm Unavailable",
  take over the `upstream bobik_controller` block from the template: the plain `server controller:8080;` isn't enough
- `DOMAIN`, `IP` and `CAMERA_URL` from `deploy.conf` don't change it, unless you use `./deploy.sh --nginx`

## Everyday use

| | |
| --- | --- |
| State | `docker compose ps` |
| Log | `docker compose logs -f controller` |
| Log files | `logs/controller.log`, `logs/nginx.log` and `logs/frontend.log` stay when containers are removed. Each starts anew at 10 MB, and the two before it are kept as `.1` and `.2` |
| After changing the nginx config | `docker compose exec nginx nginx -c /etc/nginx/bobik/nginx.conf -t`, then `docker compose restart nginx` |
| After changing controller config | `docker compose restart controller` |
| After changing the UI, a `Dockerfile` or `requirements.txt` | on the Mac: `./build.sh --target linux/arm64`, then `./deploy.sh` |
| After changing only the controller's code | on the Mac: `./deploy.sh` |
| After changing `deploy.conf` or `controller/config/` on the Mac | `./deploy.sh --config`, see below |
| After changing controller code directly on the Pi | `docker compose restart controller`. The next `./deploy.sh` replaces it |

- After a restart the alarm returns to its last armed state and profile, about 7 seconds after the start.
  The event log then says "restored after restart". If the saved state is unreadable, it stays disarmed
  and logs that.
- If the serial adapter is unplugged while running, the controller restarts itself once it is back under
  the same name. If it came back under another one (`ls /dev/ttyUSB*`), the alarm stays down until
  `docker compose restart controller`, which needs `SERIAL` in `deploy.conf` to be the `/dev/serial/by-id/` name.
  If it is missing when the container starts, Docker can't start it: plug it in, then `docker compose up -d`.

## Building and deploying from the Mac

`./build.sh --target ...` builds the images and the UI. It needs Docker Desktop, Node and internet, but not the
machine. The processor always has to be given. It ends with the build's hash and time, and each build adds that
line to `BUILD_IDS`, which git ignores. The start of the hash is also in `frontend/out/_next/BUILD_ID`,
so also on the machine.

The `mac/` targets make Linux images too, as that is what Docker Desktop runs. `./deploy.sh` can't install on a Mac.
Instead, start nginx and the UI in this folder. That needs `certs/` and `nginx/conf/nginx.conf` here:

    docker compose up -d --no-build --no-deps --wait frontend nginx

The controller can't run on a Mac: Docker Desktop can't pass on the Arduino or the sound device. The page then has
only the video and says "Alarm Unavailable".

`./deploy.sh` checks the machine, then copies the last build and the controller's code there with rsync and starts
it. It never builds, and needs Docker Desktop but no internet. It stops if there is no build or the images are for
another processor, and warns if something was changed since the build.

- Images are sent only if they changed: after editing a `Dockerfile`, `requirements.txt` or
  `static-server.conf`, or when there is a newer base image.
- A new UI needs no restart. If the controller's code or any settings changed, the containers restart.
- Replaced files stay on the machine as `.bak`. If something required is missing, nothing is copied.
- It never touches the certificates or the saved state.
- Without options it doesn't write any settings. It only lists those that are missing or differ on the machine.
  `--config` writes `.env`, `controller/config/` and the e-mail settings, `--nginx` writes `nginx.conf`.
- So after changing `deploy.conf`, use `--config` for `DENON`, `SERIAL` and `SMTP_CONFIG`, `--nginx` for `CAMERA_URL`,
  and both for `DOMAIN` and `IP`. Your other lines in `.env` stay. More addresses that the UI may be opened from
  go into `CORSconfig.json`.
- If something doesn't start, it shows the log and ends with `FAILED`. The alarm may be off until that is fixed.

## Back to the setup without Docker

`docker compose down`, then start the old one as before. It uses the same `controller/config/` and
`controller/state/`. The UI now expects the controller at its own address, so if you rebuild it for the
old setup: `NEXT_PUBLIC_API_URL=https://bobik.lan:8080 npm run build-static`
