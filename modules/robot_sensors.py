"""Secondary UNO telemetry and servo controls, through the same authorized DevKit.

Sensor status uses the bridge's cached UART telemetry; no motor command or AI is issued.
Servo commands return a pending ID until the second Arduino acknowledges them.
"""
from __future__ import annotations

import http.client
import json
import time
import threading
from urllib.parse import urlencode
from modules.robot_control import robot_settings, RobotBusyError, RobotConnectionError

_servo_lock = threading.Lock()
_latest_sequence = 0


def _parse_telemetry(raw: bytes) -> dict:
    try:
        d = json.loads(raw)
        def number(key, lo, hi, nullable=False):
            v = d[key]
            if v is None and nullable: return None
            if type(v) is not int or not lo <= v <= hi: raise ValueError(key)
            return v
        def flag(key, nullable=False):
            v = d[key]
            if v is None and nullable: return None
            if type(v) is not bool: raise ValueError(key)
            return v
        temperature=number("temp_tenths",-400,800,True)
        humidity=number("humidity_tenths",0,1000,True)
        result={"temperature_c": None if temperature is None else temperature/10,
                "humidity_percent": None if humidity is None else humidity/10,
                "soil_raw":number("soil_raw",0,1023),"soil_percent":number("soil_percent",0,100,True),
                "fire":flag("fire"),"motion":flag("motion",True),"camera_angle":number("camera_angle",20,160),
                "probe_angle":number("probe_angle",0,180),"probe_stowed":flag("probe_stowed"),"probe_ready":flag("probe_ready"),
                "travel_allowed":flag("travel_allowed"),"last_ack":number("last_ack",0,2**32-1),"pending_id":number("pending_id",0,2**32-1)}
        if ((result["probe_stowed"] and result["probe_ready"]) or
                (not result["probe_ready"] and result["soil_percent"] is not None)):
            raise ValueError("probe state")
        return result
    except (ValueError, TypeError, KeyError, UnicodeDecodeError) as exc:
        raise RobotConnectionError("Invalid Sensor UNO telemetry. Upload matching ESP32 and Sensor UNO firmware.") from exc


def request_sensors(email: str, device: str | None = None, value: int | None = None, sequence: int | None = None) -> dict:
    global _latest_sequence
    ip, token, owner = robot_settings()
    if email.casefold() != owner:
        raise PermissionError("Sensor controls are restricted to the configured operator.")
    if device is not None:
        if (device not in {"camera","probe"} or type(value) is not int or
                (device=="camera" and not 20<=value<=160) or (device=="probe" and value not in {0,1}) or
                type(sequence) is not int or sequence<=0):
            raise ValueError("Invalid servo command.")
        if not _servo_lock.acquire(blocking=False):
            raise RobotBusyError("A servo command is already in progress.")
    conn=None
    try:
        if device is not None:
            now=time.time_ns()//1_000_000
            if sequence<=_latest_sequence or not now-2500<=sequence<=now+500:
                raise RobotBusyError("Stale servo command refused.")
            _latest_sequence=sequence
        conn=http.client.HTTPConnection(ip,80,timeout=1.2)
        headers={"X-Robot-Token":token,"Accept":"application/json","Connection":"close"}
        if device is None:
            conn.request("GET","/sensors/status",headers=headers)
        else:
            headers["Content-Type"]="application/x-www-form-urlencoded"
            conn.request("POST","/sensors/servo",body=urlencode({"device":device,"value":value}),headers=headers)
        response=conn.getresponse()
        if response.status==409: raise RobotBusyError("Stop the robot and wait for its stop acknowledgment or the previous servo command.")
        if response.status==503: raise RobotConnectionError("Sensor UNO offline. Check its power, UART wiring and 9600 baud.")
        if response.status!=(200 if device is None else 202):
            raise RobotConnectionError("Sensor endpoint unavailable. Check firmware and token.")
        raw=response.read(2049)
        if len(raw)>2048: raise RobotConnectionError("Sensor response too large.")
        if device is None: return _parse_telemetry(raw)
        try:
            result=json.loads(raw); command_id=result["command_id"]
            if result["status"]!="pending" or type(command_id) is not int or not 1<=command_id<=2**32-1: raise ValueError
            return {"status":"pending","command_id":command_id}
        except (ValueError,TypeError,KeyError,UnicodeDecodeError) as exc:
            raise RobotConnectionError("Servo acknowledgment invalid; check robot physically.") from exc
    except (OSError,http.client.HTTPException) as exc:
        raise RobotConnectionError("Cannot reach sensor bridge. Check DevKit power and Wi-Fi.") from exc
    finally:
        if conn is not None: conn.close()
        if device is not None: _servo_lock.release()
