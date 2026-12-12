"""WSGI entry point for PythonAnywhere (and any WSGI server).

On PythonAnywhere, point the WSGI configuration file at this module:

    import sys
    path = "/home/<you>/SecureChat/web"
    if path not in sys.path:
        sys.path.insert(0, path)
    from wsgi import application

Socket.IO runs with async_mode="threading" and automatically falls back to
HTTP long-polling, which works behind WSGI.
"""
from app import app as application

if __name__ == "__main__":
    application.run()
