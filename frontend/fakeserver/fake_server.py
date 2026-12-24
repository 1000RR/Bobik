"""Fake Bobik backend for front end development. No serial port, CAN bus, or certs.

Speaks the same Socket.IO events as controller/server.py, over plain HTTP on localhost.
Arm, disarm, profile, email profile, garage door and clear-data change in-memory state; every other
button is only recorded as a past event. The past events start with several thousand made-up ones.

    npm run fake-server   # this file
    npm run dev:fake      # the UI, pointed at it

To open the UI on another device in the same network, as http://<this computer's IP>:3000, run these instead:

    npm run fake-server:lan
    npm run dev:fake:lan
"""
import asyncio
import io
import json
import sys
import tempfile
import time
from datetime import datetime
from pathlib import Path

import socketio
import uvicorn

FRONTEND = Path(__file__).resolve().parent.parent
CONTROLLER = FRONTEND.parent / "controller"
PORT = 8080

sys.dont_write_bytecode = True
sys.path.insert(0, str(CONTROLLER))
from alarmconstants import DEVICE_DICTIONARY, GARAGE_DOOR_SENSOR_ID, SMTP_PROFILES  # noqa: E402
from eventlog import EventLog  # noqa: E402
from plugins.smtp.plugin import is_known_profile_id, load_batch_seconds, load_profile_ids  # noqa: E402

config = json.loads((CONTROLLER / "config" / "alarmProfiles.json").read_text())
profiles = config["profiles"]
devices = {
    id: name
    for id, name in DEVICE_DICTIONARY.items()
    if not name.startswith("HOMEBASE") and "VIRTUAL" not in name
}

state = {"armed": False, "profile": 0, "garage_open": False, "smtp": SMTP_PROFILES[0]["name"]}
event_log_folder = tempfile.TemporaryDirectory()
event_log = EventLog(str(Path(event_log_folder.name) / "events.db"))


MADE_UP_EVENTS = 7000  # more than the 500 in the page and the 5000 in memory


def add_made_up_events():
    names = [name.split("|")[1].strip() + " " + id for id, name in devices.items()]
    now = time.time()
    for number in range(MADE_UP_EVENTS):
        event, source = [
            ("SENSOR TRIGGERED WITH NO ALARM", names[number // 4 % len(names)]),
            ("SENSOR TRIGGER STOPPED", names[number // 4 % len(names)]),
            ("ARMED", "FAKE SERVER"),
            ("DISARMED", "FAKE SERVER"),
        ][number % 4]
        event_log.add(event, source, at=now - (MADE_UP_EVENTS - number) * 1000)
        if number == 119:
            event_log.clear()


add_made_up_events()

# Logs invalid batch times, as the real server does. No email is sent from here.
smtp_batch_seconds = load_batch_seconds(SMTP_PROFILES, CONTROLLER / "config" / "smtp-config.json")

# Likewise for unknown email profile ids in alarmProfiles.json
smtp_names_by_id = load_profile_ids(SMTP_PROFILES)
smtp_name_by_alarm_profile = {
    number: smtp_names_by_id[profile["smtpProfileId"]]
    for number, profile in enumerate(profiles)
    if profile.get("smtpProfileId") is not None
    and is_known_profile_id(
        profile["smtpProfileId"], smtp_names_by_id, f"alarm profile {profile['name']!r}"
    )
}

sio = socketio.AsyncServer(async_mode="asgi", cors_allowed_origins="*")
socket_app = socketio.ASGIApp(sio)

VIDEO_PICTURE = (FRONTEND / "public/assets/dogue.jpg").read_bytes()
VIDEO_FRAME_SECONDS = 0.1


def video_frame():
    """The picture with the current time on it, or just the picture if Pillow is not installed."""
    try:
        from PIL import Image, ImageDraw
    except ImportError:
        return VIDEO_PICTURE
    image = Image.open(io.BytesIO(VIDEO_PICTURE)).convert("RGB")
    clock = Image.new("RGB", (70, 14))
    ImageDraw.Draw(clock).text((4, 1), datetime.now().strftime("%H:%M:%S.%f")[:-5], fill="white")
    image.paste(clock.resize((420, 84)), (image.width - 440, 20))
    frame = io.BytesIO()
    image.save(frame, "JPEG", quality=80)
    return frame.getvalue()


async def stream_video(receive, send):
    """MJPEG, like the camera: whole pictures one after another until the browser hangs up."""

    async def send_frames():
        await send({
            "type": "http.response.start",
            "status": 200,
            "headers": [
                (b"content-type", b"multipart/x-mixed-replace; boundary=frame"),
                (b"cache-control", b"no-store"),
            ],
        })
        while True:
            frame = video_frame()
            head = f"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: {len(frame)}\r\n\r\n"
            await send({
                "type": "http.response.body",
                "body": head.encode() + frame + b"\r\n",
                "more_body": True,
            })
            await asyncio.sleep(VIDEO_FRAME_SECONDS)

    print("Video stream started", flush=True)
    frames = asyncio.ensure_future(send_frames())
    try:
        while (await receive())["type"] != "http.disconnect":
            pass
    finally:
        frames.cancel()
        print("Video stream stopped", flush=True)


async def app(scope, receive, send):
    if scope["type"] == "http" and scope["path"] == "/video/":
        await stream_video(receive, send)
    else:
        await socket_app(scope, receive, send)


def status():
    triggered = [hex(GARAGE_DOOR_SENSOR_ID)] if state["garage_open"] else []
    profile = profiles[state["profile"]]
    return {
        "armStatus": "ARMED" if state["armed"] else "DISARMED",
        "alarmStatus": "NORMAL",
        "garageOpen": state["garage_open"],
        "profile": profile["name"],
        "profileNumber": str(state["profile"]),
        "currentTriggeredDevices": triggered,
        "currentMissingDevices": [],
        "everTriggered": triggered,
        "everTriggeredWithinAlarmCycle": [],
        "everTriggeredWithinArmCycle": [],
        "everMissingWithinArmCycle": [],
        "everMissingDevices": [],
        "memberCount": len(devices),
        "memberDevices": list(devices),
        "memberDevicesReadable": list(devices.values()),
        "quickSetAlarmProfiles": config["quickSetAlarmProfiles"],
        "profileDefinition": profile,
        "smtpProfile": state["smtp"],
        "smtpProfiles": [profile["name"] for profile in SMTP_PROFILES],
        "smtpBatchSeconds": smtp_batch_seconds[state["smtp"]],
        "smtpError": "fake server, no email is sent",
        "sslCertExpiry": "fake server",
    }


async def publish(to=None):
    await sio.emit("postStatus", {"message": status()}, to=to)


def send_event_changes(loop):
    def send(changes):
        asyncio.run_coroutine_threadsafe(sio.emit("postEventChanges", {"message": changes}), loop)
    event_log.on_change = send


async def record(event):
    print(event, flush=True)
    event_log.add(event, "FAKE SERVER")
    await publish()


@sio.event
async def connect(sid, environ, auth=None):
    print("Client connected", flush=True)
    if event_log.on_change is None:
        send_event_changes(asyncio.get_running_loop())


@sio.on("getEvents")
async def get_events(sid, message):
    return await asyncio.to_thread(event_log.answer, message)


@sio.on("getAlarmProfiles")
async def get_alarm_profiles(sid, message=None):
    # The UI indexes into the profiles while rendering status, so send them first.
    await sio.emit("postAlarmProfiles", {"message": {"profiles": profiles}}, to=sid)
    await publish(to=sid)


@sio.on("arm")
async def arm(sid, message=None):
    state["armed"] = True
    await record("ARMED")


@sio.on("disarm")
async def disarm(sid, message=None):
    state["armed"] = False
    await record("DISARMED")


@sio.on("setAlarmProfile")
async def set_alarm_profile(sid, message):
    number = message["message"]
    if 0 <= number < len(profiles):
        state["profile"] = number
        state["smtp"] = smtp_name_by_alarm_profile.get(number, state["smtp"])
        await record(f"SET PROFILE : {number} - {profiles[number]['name']}")


@sio.on("setSmtpProfile")
async def set_smtp_profile(sid, message):
    print("SMTP PROFILE", message["message"], flush=True)
    state["smtp"] = message["message"]
    await publish()


@sio.on("toggleGarageDoorState")
async def toggle_garage_door(sid, message=None):
    state["garage_open"] = not state["garage_open"]
    await record("GARAGE DOOR " + ("OPENED" if state["garage_open"] else "CLOSED"))


@sio.on("clearOldData")
async def clear_old_data(sid, message=None):
    print("CLEAR DATA", flush=True)
    event_log.clear()


# alarmSoundOn, checkPhones, cansendsingle, cansendrepeatedly, canstopsending
@sio.on("*")
async def anything_else(event, sid, message=None):
    detail = (message or {}).get("message")
    await record(event + (f" {detail}" if detail else ""))


if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0" if "--lan" in sys.argv else "127.0.0.1", port=PORT, log_level="warning")
