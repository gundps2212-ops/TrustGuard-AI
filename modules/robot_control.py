"""Authenticated, fixed-LAN HTTP bridge for the Arduino robot.

All movement is a short renewable pulse. The Arduino owns the motor timeout.
No user-controlled device URLs or raw serial commands are accepted.
"""
from __future__ import annotations

import http.client
import ipaddress
import json
import os
import threading
import time
from urllib.parse import urlencode

NETWORKS = tuple(ipaddress.ip_network(n) for n in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"))
DIRECTIONS = {"forward", "backward", "left", "right", "stop"}
COMMANDS = DIRECTIONS | {"auto_start", "auto_keepalive"}
AUTO_PHASES = {"checking_front", "forward", "reverse_pause", "reversing", "scanning_left", "scanning_right", "recentering", "turning", "waiting"}
MAX_SPEED = 65
AUTO_MAX_SPEED = 40
_lock = threading.Lock()
_latest_sequence = 0


class RobotConfigError(ValueError):
    pass


class RobotConnectionError(RuntimeError):
    pass


class RobotBusyError(RuntimeError):
    pass


def robot_settings() -> tuple[str, str, str]:
    try:
        ip = ipaddress.IPv4Address(os.getenv("ROBOT_ESP32_IP", "").strip())
        if not any(ip in net for net in NETWORKS):
            raise ValueError
    except ValueError as exc:
        raise RobotConfigError("Set ROBOT_ESP32_IP to the DevKit private IPv4 address in the root .env.") from exc
    token = os.getenv("ROBOT_CONTROL_TOKEN", "").strip()
    owner = os.getenv("ROBOT_OPERATOR_EMAIL", "").strip().casefold()
    if len(token) < 24 or not token.isascii() or not token.isalnum():
        raise RobotConfigError("Set ROBOT_CONTROL_TOKEN to a random alphanumeric secret of at least 24 characters.")
    if not owner or "@" not in owner:
        raise RobotConfigError("Set ROBOT_OPERATOR_EMAIL to your permitted TrustGuard login email.")
    return str(ip), token, owner


def robot_config(email: str) -> dict:
    try:
        ip, _, owner = robot_settings()
    except RobotConfigError as exc:
        return {"configured": False, "message": str(exc)}
    if email.casefold() != owner:
        return {"configured": False, "message": "Robot controls are restricted to the configured operator."}
    return {"configured": True, "ip": ip, "max_speed": MAX_SPEED, "auto_max_speed": AUTO_MAX_SPEED,
            "message": "DevKit configured. Connect to check Arduino communication."}


def _parse_status(raw: bytes) -> dict:
    try:
        data = json.loads(raw)
        direction = data["direction"]
        speed = data["speed"]
        distance = data["distance_cm"]
        blocked = data["blocked"]
        mode = data["mode"]
        phase = data["phase"]
        if (direction not in DIRECTIONS or type(speed) is not int or not 0 <= speed <= MAX_SPEED
                or (direction == "stop") != (speed == 0)
                or (distance is not None and (type(distance) is not int or not 1 <= distance <= 400))
                or type(blocked) is not bool
                or mode not in {"manual", "auto"}
                or (mode == "manual" and phase != "idle")
                or (mode == "auto" and (phase not in AUTO_PHASES or speed > AUTO_MAX_SPEED))):
            raise ValueError
        return {"direction": direction, "speed": speed, "distance_cm": distance, "blocked": blocked, "mode": mode, "phase": phase}
    except (ValueError, TypeError, KeyError, UnicodeDecodeError) as exc:
        raise RobotConnectionError("The DevKit returned invalid Arduino telemetry.") from exc


def request_robot(email: str, direction: str | None = None, speed: int = 0, sequence: int | None = None) -> dict:
    global _latest_sequence
    ip, token, owner = robot_settings()
    if email.casefold() != owner:
        raise PermissionError("Robot controls are restricted to the configured operator.")
    if direction is not None and (direction not in COMMANDS or type(speed) is not int or not 0 <= speed <= MAX_SPEED
            or (direction != "stop" and speed < 20)
            or (direction in {"auto_start", "auto_keepalive"} and speed > AUTO_MAX_SPEED)):
        raise ValueError("Invalid motor direction or speed.")
    if direction is not None and (type(sequence) is not int or sequence <= 0):
        raise ValueError("Missing command sequence.")
    if direction == "stop":
        speed = 0
    # Never queue movement. A stop may wait briefly for the current request.
    acquired = _lock.acquire(timeout=1.5) if direction == "stop" else _lock.acquire(blocking=False)
    if not acquired:
        raise RobotBusyError("Robot request in progress. Release movement controls and retry.")
    connection = None
    try:
        if direction is not None:
            # Reject previously queued, out-of-order or expired movement commands
            # after authentication and after acquiring the device lock.
            assert sequence is not None
            now = time.time_ns() // 1_000_000
            if direction != "stop" and (sequence <= _latest_sequence or not now - 2500 <= sequence <= now + 500):
                raise RobotBusyError("Stale movement command refused. Release and press again.")
            # Stops always execute. Do not let an implausible value poison the sequence.
            if sequence <= now + 500:
                _latest_sequence = max(_latest_sequence, sequence)
        connection = http.client.HTTPConnection(ip, 80, timeout=1.2)
        headers = {"X-Robot-Token": token, "Accept": "application/json", "Connection": "close"}
        if direction is None:
            connection.request("GET", "/status", headers=headers)
        else:
            headers["Content-Type"] = "application/x-www-form-urlencoded"
            connection.request("POST", "/command", body=urlencode({"direction": direction, "speed": speed}), headers=headers)
        response = connection.getresponse()
        if response.status == 409:
            raise RobotBusyError("Drive inhibited: Sensor UNO offline or soil probe not stowed. Stop, stow the probe, and reconnect.")
        if response.status != 200:
            raise RobotConnectionError("DevKit rejected the request or Arduino did not acknowledge it. Check the token and serial wiring.")
        data = response.read(2049)
        if len(data) > 2048:
            raise RobotConnectionError("Robot response exceeded the allowed size.")
        return _parse_status(data)
    except (OSError, http.client.HTTPException) as exc:
        raise RobotConnectionError("Robot unreachable. Check DevKit power, IP, Wi-Fi and Arduino serial connection.") from exc
    finally:
        if connection is not None:
            connection.close()
        _lock.release()
