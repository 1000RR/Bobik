import asyncio
import json
import os
from queue import Empty, Queue
import subprocess
import threading
from uuid import uuid4

from fastapi import FastAPI
import socketio
import uvicorn

import alarm


thisDir = os.path.dirname(os.path.abspath(__file__))
serverKeysDir = os.path.join(thisDir, "server-keys")

CERT_EXPIRY_DATE = subprocess.run(
    [os.path.join(serverKeysDir, "get-cert-expiry.sh")],
    stdout=subprocess.PIPE,
    stderr=subprocess.PIPE,
    text=True,
).stdout.rstrip("\n")

print("SSL CERT EXPIRY DATE: " + CERT_EXPIRY_DATE)

with open(os.path.join(thisDir, "CORSconfig.json"), "r") as file:
    CORS = json.loads(file.read())

with open(os.path.join(thisDir, "serverConfig.json"), "r") as file:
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
async def get_status():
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
    return environ.get("REMOTE_ADDR", "unknown")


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


@sio.on("getPastEvents")
async def getPastEvents(sid, message):
    response = await requestAlarmResponse(
        "GET-PAST-EVENTS", getClientIp(sio.get_environ(sid) or {})
    )
    await sio.emit("postPastEvents", {"message": json.loads(response)}, to=sid)


@sio.on("getStatus")
async def getStatus(sid, message):
    await sendStateConditionally(
        "force-update-status",
        "force-update-past-events",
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
    last_past_events_str = ""
    while client_count:
        last_status_str, last_past_events_str = await sendStateConditionally(
            last_status_str,
            last_past_events_str,
            INTERNAL_REQUEST_IP,
        )
        await asyncio.sleep(1)


async def sendStateConditionally(last_status_str, last_past_events_str, ip):
    global new_client_exists

    statusResponse = await requestAlarmResponse("ALARM-STATUS", ip)
    statusJsonData = json.loads(statusResponse)
    statusJsonData["sslCertExpiry"] = CERT_EXPIRY_DATE

    pastEventsResponse = await requestAlarmResponse("GET-PAST-EVENTS", ip)
    pastEventsJsonData = json.loads(pastEventsResponse)

    if statusResponse != last_status_str or new_client_exists:
        print("Sending status update to connected clients")
        await sio.emit("postStatus", {"message": statusJsonData})

    if pastEventsResponse != last_past_events_str or new_client_exists:
        print("Sending pastEvents update to connected clients")
        await sio.emit("postPastEvents", {"message": pastEventsJsonData})

    new_client_exists = False
    return statusResponse, pastEventsResponse


def main():
    print("Python API Server started")
    alarm_thread = threading.Thread(
        target=alarm.run,
        args=(webserver_message_queue,),
        daemon=True,
    )
    alarm_thread.start()
    uvicorn.run(
        asgi_app,
        host=SERVER_BIND_HOST,
        port=SERVER_PORT,
        ssl_certfile=os.path.join(serverKeysDir, "bobik-cert.pem"),
        ssl_keyfile=os.path.join(serverKeysDir, "bobik-key.pem"),
    )


if __name__ == "__main__":
    main()
