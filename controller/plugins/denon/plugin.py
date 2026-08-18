from pathlib import Path
from threading import Event, Lock, Thread
import subprocess
import time

from alarmconstants import (
    DENON_DEFAULT_VOLUME,
    DENON_POWER_ON_WAIT_SECONDS,
    DENON_SOUND_CHANNEL,
    DENON_SWITCH_INPUT_WAIT_SECONDS,
    MP3_PLAYER_PROGRAM,
    SOUND_PLAYBACK_FAILED_EVENT,
    SOUND_PLAYBACK_FINISHED_EVENT,
    SOUND_PLAY_REQUESTED_EVENT,
    SOUND_STOP_REQUESTED_EVENT,
)


class DenonPlugin:
    def __init__(self, event_callback=None):
        self._event_callback = event_callback
        self._scripts_dir = Path(__file__).parent / "scripts"
        self._lock = Lock()
        self._playback_process = None
        self._playback_thread = None
        self._stop_requested = Event()

    def handle_event(self, event_type, payload=None):
        payload = payload or {}
        if event_type == SOUND_PLAY_REQUESTED_EVENT:
            self._start_playback(payload)
        elif event_type == SOUND_STOP_REQUESTED_EVENT:
            self._stop_playback()

    def _start_playback(self, payload):
        sound_files = payload.get("sound_files", [])
        if not sound_files:
            return

        with self._lock:
            if self._playback_thread and self._playback_thread.is_alive():
                return
            self._stop_requested.clear()
            self._playback_thread = Thread(
                target=self._play,
                args=(list(sound_files), payload.get("volume", DENON_DEFAULT_VOLUME)),
                daemon=True,
            )
            self._playback_thread.start()

    def _stop_playback(self):
        self._stop_requested.set()
        with self._lock:
            if self._playback_process and self._playback_process.poll() is None:
                self._playback_process.terminate()

    def _play(self, sound_files, volume):
        initial_state = None
        try:
            initial_state = self._get_initial_state()
            if initial_state is None:
                return

            self._set_playback_state(initial_state, volume)
            if self._stop_requested.is_set():
                return

            with self._lock:
                self._playback_process = subprocess.Popen(
                    [*MP3_PLAYER_PROGRAM, *sound_files]
                )
            self._playback_process.wait()
            if not self._stop_requested.is_set():
                self._emit(SOUND_PLAYBACK_FINISHED_EVENT, {"sound_files": sound_files})
        except Exception as error:
            self._emit(
                SOUND_PLAYBACK_FAILED_EVENT,
                {"sound_files": sound_files, "error": str(error)},
            )
        finally:
            with self._lock:
                self._playback_process = None
            if initial_state:
                self._restore_initial_state(initial_state)

    def _get_initial_state(self):
        power_status = self._get_script_output("denonpowerstatus.sh")
        if not power_status:
            self._emit(SOUND_PLAYBACK_FAILED_EVENT, {"error": "Denon receiver not found"})
            return None

        channel_status = self._get_script_output("denonchannelstatus.sh")
        volume_status = self._get_script_output("denonvolumestatus.sh")
        try:
            volume = str(int(float(volume_status) + 81)) if volume_status != "--" else "0"
        except ValueError:
            self._emit(
                SOUND_PLAYBACK_FAILED_EVENT,
                {"error": f"Invalid Denon volume status: {volume_status}"},
            )
            return None
        return power_status, channel_status, volume

    def _set_playback_state(self, initial_state, volume):
        power_status, channel_status, _ = initial_state
        if power_status != "ON" or channel_status != DENON_SOUND_CHANNEL:
            self._run_script("denonon.sh")
            time.sleep(
                DENON_POWER_ON_WAIT_SECONDS
                if power_status != "ON"
                else DENON_SWITCH_INPUT_WAIT_SECONDS
            )
        self._run_script("denonvol.sh", str(volume))

    def _restore_initial_state(self, initial_state):
        power_status, channel_status, volume = initial_state
        if power_status != "ON":
            self._run_script("denonoff.sh")
            return

        self._run_script("denonvol.sh", volume)
        if channel_status != DENON_SOUND_CHANNEL:
            self._run_script("denonchannel.sh", channel_status)

    def _get_script_output(self, script_name):
        result = self._run_script(script_name, capture_output=True)
        return result.stdout.strip() if result.returncode == 0 else ""

    def _run_script(self, script_name, *arguments, capture_output=False):
        return subprocess.run(
            [str(self._scripts_dir / script_name), *arguments],
            capture_output=capture_output,
            text=capture_output,
            check=False,
        )

    def _emit(self, event_type, payload):
        if self._event_callback:
            self._event_callback(event_type, payload)


def create_plugin(event_callback=None):
    return DenonPlugin(event_callback)
