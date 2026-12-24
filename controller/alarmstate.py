"""Keeps the armed state on disk, so that it survives a restart or power cut."""
import json
import os

FILE_NAME = "alarm-state.json"


def save(path, armed, profile_number, profile_name, devices):
    """devices: {hex id: device type}. Raises OSError.

    The file is replaced in one step: a power cut leaves either the old or the new one.
    """
    temp_path = path + ".tmp"
    with open(temp_path, "w") as file:
        json.dump(
            {
                "armed": armed,
                "profileNumber": profile_number,
                "profileName": profile_name,
                "devices": devices,
            },
            file,
            indent=4,
        )
        file.flush()
        os.fsync(file.fileno())
    os.replace(temp_path, path)
    directory = os.open(os.path.dirname(path), os.O_RDONLY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)


def load(path):
    """Returns the saved dict, or None if nothing was saved yet. Raises OSError or ValueError."""
    try:
        with open(path) as file:
            state = json.load(file)
    except FileNotFoundError:
        return None
    if (
        not isinstance(state, dict)
        or type(state.get("armed")) is not bool
        or type(state.get("profileNumber")) is not int
        or not isinstance(state.get("profileName"), str)
        or not isinstance(state.get("devices"), dict)
    ):
        raise ValueError("unexpected contents")
    for device_id in state["devices"]:
        if hex(int(device_id, 16)) != device_id:
            raise ValueError(f"unexpected device id {device_id}")
    return state


def find_profile(state, profile_names):
    """Returns the number of the saved profile, or None if it no longer exists.

    Goes by name if the profiles were reordered since.
    """
    number, name = state["profileNumber"], state["profileName"]
    if -1 <= number < len(profile_names) and profile_names[number] == name:
        return number
    return profile_names.index(name) if name in profile_names else None
