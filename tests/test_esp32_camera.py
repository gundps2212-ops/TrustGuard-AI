import base64
import io
import os
import unittest
from unittest.mock import MagicMock, patch

from PIL import Image
from modules import esp32_camera as camera


def jpeg_data():
    buffer = io.BytesIO()
    Image.new("RGB", (12, 12), (20, 120, 40)).save(buffer, format="JPEG")
    return buffer.getvalue()


def jpeg_url():
    return "data:image/jpeg;base64," + base64.b64encode(jpeg_data()).decode("ascii")


class CameraTests(unittest.TestCase):
    def test_private_ip_configuration(self):
        for value in ("192.168.1.50", "10.0.0.4", "172.20.5.1"):
            with patch.dict(os.environ, {"ESP32_CAM_IP": value}):
                self.assertEqual(camera.camera_ip(), value)
                self.assertEqual(camera.camera_config()["stream_url"], f"http://{value}:81/stream")

    def test_reject_invalid_hosts(self):
        for value in ("", "http://192.168.1.50", "192.168.1.50:81", "192.168.1.50/capture",
                      "8.8.8.8", "127.0.0.1", "169.254.169.254", "example.com", "::1"):
            with patch.dict(os.environ, {"ESP32_CAM_IP": value}):
                self.assertFalse(camera.camera_config()["configured"])
                with self.assertRaises(camera.CameraConfigError):
                    camera.camera_ip()

    @patch.object(camera.http.client, "HTTPConnection")
    def test_capture_valid_jpeg(self, connection):
        response = connection.return_value.getresponse.return_value
        response.status = 200
        response.getheader.return_value = "image/jpeg"
        response.read.return_value = jpeg_data()
        result = camera.capture_photo("192.168.1.50")
        self.assertTrue(result.startswith("data:image/jpeg;base64,"))
        connection.assert_called_once_with("192.168.1.50", 80, timeout=10)
        self.assertEqual(connection.return_value.request.call_args.args, ("GET", "/capture"))
        connection.return_value.close.assert_called_once()

    @patch.object(camera.http.client, "HTTPConnection")
    def test_redirect_not_followed(self, connection):
        connection.return_value.getresponse.return_value.status = 302
        with self.assertRaises(camera.CameraCaptureError):
            camera.capture_photo("192.168.1.50")
        connection.return_value.request.assert_called_once()

    @patch.object(camera.http.client, "HTTPConnection")
    def test_malformed_photo(self, connection):
        response = connection.return_value.getresponse.return_value
        response.status = 200
        response.getheader.return_value = "image/jpeg"
        response.read.return_value = b"not actually a JPEG"
        with self.assertRaises(camera.CameraCaptureError):
            camera.capture_photo("192.168.1.50")

    @patch.object(camera.http.client, "HTTPConnection")
    def test_network_failure(self, connection):
        connection.return_value.request.side_effect = TimeoutError("unreachable")
        with self.assertRaises(camera.CameraCaptureError):
            camera.capture_photo("192.168.1.50")

    def test_automatic_analysis_uses_captured_photo(self):
        text = '{"assessment":"possible_issue","possible_disease":"Possible leaf spot","observations":"Dark spots","next_steps":"Inspect other leaves"}'
        photo = jpeg_url()
        with patch.dict(os.environ, {"ESP32_CAM_IP":"192.168.1.50"}), patch.object(camera, "capture_photo", return_value=photo), patch.object(camera, "generate", return_value=(text, "test-model")) as gen:
            result = camera.scan_plant("Tomato", "English")
        self.assertEqual(result["photo"], photo)
        self.assertEqual(result["analysis_status"], "ok")
        self.assertEqual(result["possible_disease"], "Possible leaf spot")
        self.assertEqual(gen.call_args.args[0], "Gemini")
        self.assertIn("Tomato", gen.call_args.args[1])
        self.assertEqual(gen.call_args.args[2][1], "image/jpeg")

    def test_provider_failure_keeps_photo_and_hides_exception(self):
        photo = jpeg_url()
        with patch.dict(os.environ, {"ESP32_CAM_IP":"192.168.1.50"}), patch.object(camera, "capture_photo", return_value=photo), patch.object(camera, "generate", side_effect=RuntimeError("secret-api-key")):
            result = camera.scan_plant("", "Marathi")
        self.assertEqual(result["photo"], photo)
        self.assertEqual(result["analysis_status"], "unavailable")
        self.assertNotIn("secret-api-key", str(result))

    def test_unstructured_and_nonplant_results(self):
        self.assertEqual(camera.parse_assessment("unclear image")["assessment"], "unclear")
        result = camera.parse_assessment('{"assessment":"not_plant","possible_disease":"wrong claim"}')
        self.assertEqual(result["possible_disease"], "")
        fenced = camera.parse_assessment('```json\n{"assessment":"unclear","observations":"Blurred"}\n```')
        self.assertEqual(fenced["observations"], "Blurred")

    def test_no_overlapping_scans(self):
        with patch.dict(os.environ, {"ESP32_CAM_IP":"192.168.1.50"}):
            camera._scan_lock.acquire()
            try:
                with self.assertRaises(camera.CameraBusyError):
                    camera.scan_plant("", "English")
            finally:
                camera._scan_lock.release()

if __name__ == "__main__":
    unittest.main()
