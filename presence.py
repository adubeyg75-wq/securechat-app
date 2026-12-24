"""Live presence tracking (users can have several tabs/devices open)."""
import threading

_lock = threading.Lock()
_counts = {}
_fg = {}  # socket sid -> user id (visible/foreground connections)


def add(user_id):
    with _lock:
        _counts[user_id] = _counts.get(user_id, 0) + 1


def remove(user_id):
    with _lock:
        if user_id in _counts:
            _counts[user_id] -= 1
            if _counts[user_id] <= 0:
                _counts.pop(user_id, None)


def is_online(user_id) -> bool:
    with _lock:
        return _counts.get(user_id, 0) > 0


def set_foreground(user_id, active: bool, sid=None):
    """Track whether a given socket connection is in the visible/foreground app."""
    if sid is None:
        return
    with _lock:
        if active:
            _fg[sid] = user_id
        else:
            _fg.pop(sid, None)


def clear_foreground(sid=None):
    if sid is None:
        return
    with _lock:
        _fg.pop(sid, None)


def is_foreground(user_id) -> bool:
    with _lock:
        return user_id in _fg.values()


def online_ids():
    with _lock:
        return set(_counts.keys())
