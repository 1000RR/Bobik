import asyncio
import json
import os
from queue import Empty, Queue
import signal
import subprocess
import sys
import threading
import time
import traceback
from uuid import uuid4

from fastapi import FastAPI, Response
import serial
import socketio
import uvicorn

import alarm
from paths import THIS_DIR, config_path


serverKeysDir = os.path.join(THIS_DIR, "server-keys")
CERT_FILE = os.environ.get("BOBIK_CERT_FILE") or os.path.join(serverKeysDir, "bobik-cert.pem")

# Set when nginx is the only one that can reach this server: it does the TLS and the checking of
# client certificates, and passes on the address of the client.
BEHIND_PROXY = os.environ.get("BOBIK_BEHIND_PROXY") == "1"

CERT_EXPIRY_DATE = subprocess.run(
    [os.path.join(THIS_DIR, "get-cert-expiry.sh"), CERT_FILE],
    stdout=subprocess.PIPE,
    stderr=subprocess.PIPE,
    text=True,
).stdout.rstrip("\n")

print("SSL CERT EXPIRY DATE: " + CERT_EXPIRY_DATE)

with open(config_path("CORSconfig.json"), "r") as file:
    CORS = json.loads(file.read())
# the addresses from deploy.conf
CORS += os.environ.get("BOBIK_ORIGINS", "").split()

with open(config_path("serverConfig.json"), "r") as file:
    serverConfig = json.loads(file.read())

SERVER_BIND_HOST = serverConfig["bindHost"]
SERVER_PORT = serverConfig["port"]
INTERNAL_REQUEST_IP = serverConfig["internalRequestIp"]

webserver_message_queue = Queue()
app = FastAPI()
sio = socketio.AsyncServer(
    async_mode="asgi",
    cors_allowed_origins=CORS,
    ping_timeout=11,
    ping_interval=5,
)
asgi_app = socketio.ASGIApp(sio, other_asgi_app=app)

new_client_exists = False
client_count = 0
state_task = None


@app.get("/status")
async def get_status(response: Response):
    try:
        await requestAlarmResponse("ALARM-STATUS", INTERNAL_REQUEST_IP)
    except TimeoutError:
        response.status_code = 503
        return {"status": "alarm not responding"}
    return {"status": "ok"}


@app.middleware("http")
async def add_no_cache_header(request, call_next):
    response = await call_next(request)
    response.headers["Cache-Control"] = "no-cache, no-store, must-revalidate, max-age=0"
    response.headers["Pragma"] = "no-cache"
    response.headers["Expires"] = "0"
    return response


def generateUUID():
    return uuid4().hex


def getClientIp(environ):
    if BEHIND_PROXY and environ.get("HTTP_X_FORWARDED_FOR"):
        # the last one was added by nginx, any before it came from the client and can be made up
        return environ["HTTP_X_FORWARDED_FOR"].split(",")[-1].strip()
    client = environ.get("asgi.scope", {}).get("client")  # REMOTE_ADDR is always 127.0.0.1
    return client[0] if client else "unknown"


def enqueueAlarmRequest(request, ip, responseQueue=None):
    message = {
        "request": request,
        "web_request_id": generateUUID(),
        "ip": ip,
    }
    if responseQueue is not None:
        message["responseQueue"] = responseQueue
    webserver_message_queue.put(message)


async def requestAlarmResponse(request, ip):
    responseQueue = Queue()
    enqueueAlarmRequest(request, ip, responseQueue)
    try:
        return (await asyncio.to_thread(responseQueue.get, True, 5))["response"]
    except Empty as error:
        raise TimeoutError(f"Timed out waiting for alarm response to {request}") from error


@sio.event
async def connect(sid, environ, auth=None):
    global client_count
    global new_client_exists
    global state_task

    if alarm.eventLog.on_change is None:
        sendEventChanges(asyncio.get_running_loop())
    client_count += 1
    new_client_exists = True
    print("Client connected")
    if state_task is None or state_task.done():
        state_task = sio.start_background_task(updateStateTask)


@sio.event
async def disconnect(sid):
    global client_count
    global state_task

    client_count = max(0, client_count - 1)
    if client_count == 0 and state_task:
        state_task.cancel()
        state_task = None
    print("Disconnected")


# the answer goes back as the acknowledgement. New events are sent to everyone by sendEventChanges
@sio.on("getEvents")
async def getEvents(sid, message):
    before = message.get("before")
    if before is not None and type(before) is not int:
        return {"error": "before must be an id"}
    return await asyncio.to_thread(alarm.eventLog.page, before, message.get("includeCleared") is True)


@sio.on("getStatus")
async def getStatus(sid, message):
    await sendStateConditionally(
        "force-update-status",
        getClientIp(sio.get_environ(sid) or {}),
    )


@sio.on("arm")
async def arm(sid, message):
    print(">>>>ARMING")
    enqueueAlarmRequest("ENABLE-ALARM", getClientIp(sio.get_environ(sid) or {}))


@sio.on("disarm")
async def disarm(sid, message):
    print(">>>DISARMING")
    enqueueAlarmRequest("DISABLE-ALARM", getClientIp(sio.get_environ(sid) or {}))


@sio.on("alarmSoundOn")
async def alarmSoundOn(sid, message):
    enqueueAlarmRequest("FORCE-ALARM-SOUND-ON", getClientIp(sio.get_environ(sid) or {}))


@sio.on("clearOldData")
async def clearOldData(sid, message):
    enqueueAlarmRequest("CLEAR-OLD-DATA", getClientIp(sio.get_environ(sid) or {}))


@sio.on("checkPhones")
async def checkPhones(sid, message):
    enqueueAlarmRequest("ALERT-CHECK-PHONES", getClientIp(sio.get_environ(sid) or {}))


@sio.on("toggleGarageDoorState")
async def toggleGarageDoorState(sid, message):
    enqueueAlarmRequest("TOGGLE-GARAGE-DOOR-STATE", getClientIp(sio.get_environ(sid) or {}))


@sio.on("cansendrepeatedly")
async def canSendRepeatedly(sid, message):
    enqueueAlarmRequest(
        "CAN-REPEATEDLY-SEND-" + message["message"],
        getClientIp(sio.get_environ(sid) or {}),
    )


@sio.on("cansendsingle")
async def canSendSingle(sid, message):
    enqueueAlarmRequest(
        "CAN-SINGLE-SEND-" + message["message"],
        getClientIp(sio.get_environ(sid) or {}),
    )


@sio.on("canstopsending")
async def canStopSending(sid, message):
    enqueueAlarmRequest("CAN-STOP-SENDING", getClientIp(sio.get_environ(sid) or {}))


@sio.on("getAlarmProfiles")
async def getAlarmProfiles(sid, message):
    response = await requestAlarmResponse(
        "GET-ALARM-PROFILES", getClientIp(sio.get_environ(sid) or {})
    )
    await sio.emit("postAlarmProfiles", {"message": json.loads(response)}, to=sid)


@sio.on("setAlarmProfile")
async def setAlarmProfile(sid, message):
    enqueueAlarmRequest(
        "SET-ALARM-PROFILE-" + str(message["message"]),
        getClientIp(sio.get_environ(sid) or {}),
    )


@sio.on("setSmtpProfile")
async def setSmtpProfile(sid, message):
    enqueueAlarmRequest(
        "SET-SMTP-PROFILE-" + str(message["message"]),
        getClientIp(sio.get_environ(sid) or {}),
    )



async def updateStateTask():
    last_status_str = ""
    while client_count:
        last_status_str = await sendStateConditionally(
            last_status_str,
            INTERNAL_REQUEST_IP,
        )
        await asyncio.sleep(1)


async def sendStateConditionally(last_status_str, ip):
    global new_client_exists

    statusResponse = await requestAlarmResponse("ALARM-STATUS", ip)
    statusJsonData = json.loads(statusResponse)
    statusJsonData["sslCertExpiry"] = CERT_EXPIRY_DATE

    if statusResponse != last_status_str or new_client_exists:
        print("Sending status update to connected clients")
        await sio.emit("postStatus", {"message": statusJsonData})

    new_client_exists = False
    return statusResponse


def sendEventChanges(loop):
    """Sends new and cleared events to all clients as soon as they are written."""
    def send(changes):  # called from the thread of the event log
        asyncio.run_coroutine_threadsafe(sio.emit("postEventChanges", {"message": changes}), loop)
    alarm.eventLog.on_change = send


def runAlarm():
    """Starts the whole program anew if the alarm fails, e.g. as the USB adapter was unplugged."""
    try:
        alarm.run(webserver_message_queue)
    except BaseException:
        traceback.print_exc()
    print(">>>>THE ALARM STOPPED. RESTARTING ONCE THE SERIAL PORT WORKS", flush=True)
    alarm.ser.close()
    alarm.eventLog.flush(timeout=3)
    while True:
        time.sleep(5)
        try:
            serial.Serial(alarm.SERIAL_PORT).close()
            break
        except (OSError, serial.SerialException):
            pass
    os.execv(sys.executable, [sys.executable] + sys.argv)


def main():
    print("Python API Server started")
    # uvicorn raises the signal again after shutting down: exit normally then, so that exitSteps run
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    alarm_thread = threading.Thread(target=runAlarm, daemon=True)
    alarm_thread.start()
    tls = {} if BEHIND_PROXY else {
        "ssl_certfile": CERT_FILE,
        "ssl_keyfile": os.path.join(serverKeysDir, "bobik-key.pem"),
    }
    uvicorn.run(
        asgi_app,
        host=SERVER_BIND_HOST,
        port=SERVER_PORT,
        proxy_headers=False,  # see getClientIp
        timeout_graceful_shutdown=3,
        **tls,
    )


if __name__ == "__main__":
    main()
