"""Where the settings and saved data are. In a container both folders are mounted from outside."""
import os

THIS_DIR = os.path.dirname(os.path.abspath(__file__))
CONFIG_DIR = os.environ.get("BOBIK_CONFIG_DIR") or os.path.join(THIS_DIR, "config")
STATE_DIR = os.environ.get("BOBIK_STATE_DIR") or os.path.join(THIS_DIR, "state")


def config_path(file_name):
    return os.path.join(CONFIG_DIR, file_name)


def state_path(file_name):
    return os.path.join(STATE_DIR, file_name)
