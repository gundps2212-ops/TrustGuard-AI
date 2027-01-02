import json
import os
import unittest
import time
from unittest.mock import MagicMock, patch
from modules import robot_control as robot

ENV = {"ROBOT_ESP32_IP": "192.168.1.51", "ROBOT_CONTROL_TOKEN": "a"*48, "ROBOT_OPERATOR_EMAIL": "operator@example.com"}
OWNER = "operator@example.com"

class RobotTests(unittest.TestCase):
    def setUp(self):
        self.env = patch.dict(os.environ, ENV, clear=False)
        self.env.start()
        robot._latest_sequence = 0
        self.seq = time.time_ns() // 1_000_000
        self.addCleanup(self.env.stop)

    def test_config_and_denied_user(self):
        self.assertTrue(robot.robot_config(OWNER.upper())["configured"])
        self.assertNotIn(ENV["ROBOT_CONTROL_TOKEN"], str(robot.robot_config(OWNER)))
        self.assertFalse(robot.robot_config("other@example.com")["configured"])
        with patch("modules.robot_control.http.client.HTTPConnection") as conn:
            with self.assertRaises(PermissionError): robot.request_robot("other@example.com", "forward", 35)
            conn.assert_not_called()

    def test_only_private_fixed_ipv4(self):
        for ip in ("8.8.8.8", "127.0.0.1", "169.254.169.254", "http://192.168.1.51", "192.168.1.51/command", "example.com", ""):
            with patch.dict(os.environ, {"ROBOT_ESP32_IP": ip}):
                self.assertFalse(robot.robot_config(OWNER)["configured"], ip)

    def test_requires_secret_and_owner(self):
        for entry in ({"ROBOT_CONTROL_TOKEN": "short"}, {"ROBOT_CONTROL_TOKEN": "a"*30+"\nfoo"}, {"ROBOT_OPERATOR_EMAIL": ""}):
            with patch.dict(os.environ, entry): self.assertFalse(robot.robot_config(OWNER)["configured"])

    @patch("modules.robot_control.http.client.HTTPConnection")
    def test_move_and_stop_and_status(self, conn):
        response = conn.return_value.getresponse.return_value
        response.status = 200
        response.read.return_value = json.dumps({"direction":"forward", "speed":35, "distance_cm":85, "blocked":False,"mode":"manual","phase":"idle"}).encode()
        self.assertEqual(robot.request_robot(OWNER, "forward", 35, self.seq)["speed"], 35)
        conn.assert_called_with(ENV["ROBOT_ESP32_IP"], 80, timeout=1.2)
        self.assertEqual(conn.return_value.request.call_args.args, ("POST", "/command"))
        self.assertEqual(conn.return_value.request.call_args.kwargs["body"], "direction=forward&speed=35")
        self.assertEqual(conn.return_value.request.call_args.kwargs["headers"]["X-Robot-Token"], ENV["ROBOT_CONTROL_TOKEN"])
        response.read.return_value = b'{"direction":"stop","speed":0,"distance_cm":null,"blocked":true,"mode":"manual","phase":"idle"}'
        self.assertEqual(robot.request_robot(OWNER, "stop", 35, self.seq + 1)["direction"], "stop")
        self.assertEqual(conn.return_value.request.call_args.kwargs["body"], "direction=stop&speed=0")
        self.assertIsNone(robot.request_robot(OWNER)["distance_cm"])
        self.assertEqual(conn.return_value.request.call_args.args, ("GET", "/status"))
        conn.return_value.close.assert_called()

    @patch("modules.robot_control.http.client.HTTPConnection")
    def test_reject_bad_commands(self, conn):
        for d, s in (("http://example.com", 35), ("forward", 66), ("forward", 19), ("left", -1), ("right", True)):
            with self.assertRaises(ValueError): robot.request_robot(OWNER, d, s)
        conn.assert_not_called()

    @patch("modules.robot_control.http.client.HTTPConnection")
    def test_fails_closed_on_bad_telemetry_or_network(self, conn):
        resp = conn.return_value.getresponse.return_value
        resp.status = 200
        for raw in (b'{}', b'[]', b'{"direction":"forward","speed":0,"distance_cm":1,"blocked":false,"mode":"manual","phase":"idle"}', b'{"direction":"stop","speed":0,"distance_cm":-1,"blocked":true,"mode":"manual","phase":"idle"}', b'x'*2049):
            resp.read.return_value=raw
            with self.assertRaises(robot.RobotConnectionError): robot.request_robot(OWNER)
        resp.status = 302
        with self.assertRaises(robot.RobotConnectionError): robot.request_robot(OWNER)
        conn.side_effect=OSError
        with self.assertRaises(robot.RobotConnectionError): robot.request_robot(OWNER)
        self.assertFalse(robot._lock.locked())

    @patch("modules.robot_control.http.client.HTTPConnection")
    def test_stale_command_cannot_follow_stop(self, conn):
        resp = conn.return_value.getresponse.return_value
        resp.status = 200
        resp.read.return_value = b'{"direction":"stop","speed":0,"distance_cm":100,"blocked":false,"mode":"manual","phase":"idle"}'
        robot.request_robot(OWNER, "stop", 0, self.seq)
        conn.reset_mock()
        with self.assertRaises(robot.RobotBusyError): robot.request_robot(OWNER,"forward",35,self.seq-1)
        with self.assertRaises(robot.RobotBusyError): robot.request_robot(OWNER,"forward",35,self.seq-5000)
        conn.assert_not_called()

    @patch("modules.robot_control.http.client.HTTPConnection")
    def test_auto_start_keepalive_and_stop(self, conn):
        resp = conn.return_value.getresponse.return_value
        resp.status = 200
        resp.read.return_value = b'{"direction":"stop","speed":0,"distance_cm":null,"blocked":true,"mode":"auto","phase":"scanning_left"}'
        self.assertEqual(robot.request_robot(OWNER, "auto_start", 35, self.seq)["mode"], "auto")
        self.assertEqual(conn.return_value.request.call_args.kwargs["body"], "direction=auto_start&speed=35")
        resp.read.return_value = b'{"direction":"forward","speed":35,"distance_cm":80,"blocked":false,"mode":"auto","phase":"forward"}'
        self.assertEqual(robot.request_robot(OWNER,"auto_keepalive",35,self.seq+1)["phase"],"forward")
        with self.assertRaises(ValueError): robot.request_robot(OWNER,"auto_start",45,self.seq+2)
        with self.assertRaises(PermissionError): robot.request_robot("other@example.com","auto_start",35,self.seq+2)
        resp.read.return_value = b'{"direction":"stop","speed":0,"distance_cm":null,"blocked":true,"mode":"manual","phase":"idle"}'
        self.assertEqual(robot.request_robot(OWNER,"stop",0,self.seq+3)["mode"],"manual")
        with self.assertRaises(robot.RobotBusyError): robot.request_robot(OWNER,"auto_keepalive",35,self.seq+1)

    def test_reject_invalid_auto_telemetry(self):
        with self.assertRaises(robot.RobotConnectionError):
            robot._parse_status(b'{"direction":"auto_start","speed":35,"distance_cm":80,"blocked":false,"mode":"auto","phase":"forward"}')
        for mode, phase, speed in (("unknown","idle",35),("auto","idle",35),("manual","forward",35),("auto","forward",65)):
            with self.assertRaises(robot.RobotConnectionError):
                robot._parse_status(json.dumps({"direction":"forward","speed":speed,"distance_cm":80,"blocked":False,"mode":mode,"phase":phase}).encode())

    def test_movement_never_queues(self):
        robot._lock.acquire()
        try:
            with self.assertRaises(robot.RobotBusyError): robot.request_robot(OWNER,"forward",35,self.seq)
        finally: robot._lock.release()

if __name__ == "__main__": unittest.main()
