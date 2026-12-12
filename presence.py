"""Live presence tracking (users can have several tabs/devices open)."""
import threading

_lock = threading.Lock()
_counts = {}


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


def online_ids():
    with _lock:
        return set(_counts.keys())
