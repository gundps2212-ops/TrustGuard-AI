import json
import os
import time
import unittest
from unittest.mock import patch
from modules import robot_sensors as sensors
from modules import robot_control as robot

ENV={"ROBOT_ESP32_IP":"192.168.1.51","ROBOT_CONTROL_TOKEN":"c"*48,"ROBOT_OPERATOR_EMAIL":"operator@example.com"}
OWNER=ENV["ROBOT_OPERATOR_EMAIL"]
DATA={"temp_tenths":271,"humidity_tenths":605,"soil_raw":610,"soil_percent":None,"fire":False,"motion":None,"camera_angle":90,"probe_angle":20,"probe_stowed":True,"probe_ready":False,"travel_allowed":True,"last_ack":12,"pending_id":0}

class SensorTests(unittest.TestCase):
    def setUp(self):
        env=patch.dict(os.environ,ENV);env.start();self.addCleanup(env.stop)
        sensors._latest_sequence=0;robot._latest_sequence=0;self.now=time.time_ns()//1_000_000

    @patch("modules.robot_sensors.http.client.HTTPConnection")
    def test_live_readings_and_no_fake_percent(self,conn):
        r=conn.return_value.getresponse.return_value;r.status=200;r.read.return_value=json.dumps(DATA).encode()
        result=sensors.request_sensors(OWNER)
        self.assertEqual(result["temperature_c"],27.1);self.assertEqual(result["humidity_percent"],60.5)
        self.assertIsNone(result["soil_percent"]);self.assertIsNone(result["motion"])
        self.assertEqual(conn.return_value.request.call_args.args,("GET","/sensors/status"))
        conn.assert_called_with(ENV["ROBOT_ESP32_IP"],80,timeout=1.2)
        self.assertEqual(conn.return_value.request.call_args.kwargs["headers"]["X-Robot-Token"],ENV["ROBOT_CONTROL_TOKEN"])

    @patch("modules.robot_sensors.http.client.HTTPConnection")
    def test_servo_pending_not_confirmed_and_stale(self,conn):
        r=conn.return_value.getresponse.return_value;r.status=202;r.read.return_value=b'{"command_id":123,"status":"pending"}'
        self.assertEqual(sensors.request_sensors(OWNER,"camera",65,self.now),{"command_id":123,"status":"pending"})
        self.assertEqual(conn.return_value.request.call_args.kwargs["body"],"device=camera&value=65")
        self.assertEqual(sensors.request_sensors(OWNER,"probe",1,self.now+1)["status"],"pending")
        self.assertEqual(conn.return_value.request.call_args.kwargs["body"],"device=probe&value=1")
        conn.reset_mock()
        with self.assertRaises(robot.RobotBusyError):sensors.request_sensors(OWNER,"probe",0,self.now)
        conn.assert_not_called()

    @patch("modules.robot_sensors.http.client.HTTPConnection")
    def test_owner_and_servo_bounds(self,conn):
        with self.assertRaises(PermissionError):sensors.request_sensors("other@example.com","probe",1,self.now)
        for d,v in (("camera",181),("camera",0),("camera",True),("probe",2),("http://example.com",90)):
            with self.assertRaises(ValueError):sensors.request_sensors(OWNER,d,v,self.now)
        conn.assert_not_called()

    def test_invalid_telemetry_and_calibrated_sample(self):
        for extra in ({"soil_raw":1024},{"fire":1},{"temp_tenths":True},{"probe_ready":True},{"soil_percent":55},{"camera_angle":200}):
            with self.assertRaises(robot.RobotConnectionError):sensors._parse_telemetry(json.dumps(DATA|extra).encode())
        calibrated=DATA|{"probe_stowed":False,"probe_ready":True,"soil_percent":52,"travel_allowed":False}
        self.assertEqual(sensors._parse_telemetry(json.dumps(calibrated).encode())["soil_percent"],52)

    @patch("modules.robot_sensors.http.client.HTTPConnection")
    def test_offline_and_busy_do_not_report_success(self,conn):
        resp=conn.return_value.getresponse.return_value;resp.status=503
        with self.assertRaises(robot.RobotConnectionError):sensors.request_sensors(OWNER)
        resp.status=409
        with self.assertRaises(robot.RobotBusyError):sensors.request_sensors(OWNER,"probe",1,self.now)
        self.assertFalse(sensors._servo_lock.locked())

    @patch("modules.robot_control.http.client.HTTPConnection")
    def test_bridge_interlock_is_reported(self,conn):
        conn.return_value.getresponse.return_value.status=409
        with self.assertRaises(robot.RobotBusyError):robot.request_robot(OWNER,"auto_start",35,self.now)

if __name__=="__main__":unittest.main()
