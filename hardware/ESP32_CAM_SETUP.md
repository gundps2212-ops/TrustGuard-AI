# TrustGuard AI — ESP32-CAM plant monitor

This integration is intended for an AI Thinker ESP32-CAM running the stock Espressif CameraWebServer sketch with the matching camera module. It is a local-network feature, not a public internet camera.

## 1. Camera firmware (Arduino IDE)

If your ESP32-CAM already exposes a working CameraWebServer, do not reflash it. Go to step 2.

1. Install the ESP32 board package for Arduino IDE if it is not installed.
2. Open **File → Examples → ESP32 → Camera → CameraWebServer**. Select **AI Thinker ESP32-CAM** under Tools → Board. Use the example supplied with your installed board-package version.
3. Select the matching camera model: enable **CAMERA_MODEL_AI_THINKER** in the example's board_config.h (newer packages) or in the main sketch (older packages). Disable the other camera-model definitions. Choose a partition scheme with at least 3 MB app space if needed.
4. Set the local 2.4 GHz Wi-Fi SSID and password in the sketch. Do not put your real Wi-Fi or API credentials in GitHub.
5. Upload using your ESP32-CAM programming adapter. Disconnect GPIO0 from GND after programming if using a serial adapter that requires manual boot mode, then reset.
6. Open Serial Monitor at 115200 baud. Note the IP printed after Wi-Fi connects.

Official example: https://github.com/espressif/arduino-esp32/tree/master/libraries/ESP32/examples/Camera/CameraWebServer

## 2. Check local network

Connect laptop and camera to the same trusted Wi-Fi network. Use an adequate board-compatible power supply; do not power the camera from a weak serial adapter if it resets during streaming. Keep the camera aimed at plants.

Example only (use the actual IP from Serial Monitor):
- Camera page: http://192.168.1.50
- Single JPEG: http://192.168.1.50/capture
- MJPEG: http://192.168.1.50:81/stream

Open the capture address and the stream address in your laptop browser before using TrustGuard. Close any extra live-stream tabs so the ESP32 doesn't have to serve multiple video clients. If camera capture fails while streaming, pause the stream first, or select a lower frame size such as VGA and use a board with working PSRAM.

## 3. Set TrustGuard's camera configuration

Edit the repository-root .env (the same file containing your Supabase and Gemini settings), add or change one line:

```dotenv
ESP32_CAM_IP=192.168.1.50
```

Replace the example IP with your own camera IP. Specify only the IP, no http://, port or path. The backend accepts only private 10.x, 172.16–31.x, and 192.168.x IPv4 addresses. Restart it after a configuration change.

From your local project directory start the backend and frontend as usual:

```powershell
python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

```powershell
cd frontend
npm run dev
```

## 4. Use the monitor

1. Log in, choose **ESP32-CAM monitor** from the sidebar.
2. Click **Start live view**. This requests the real MJPEG stream directly from the camera on your LAN; it is not a recording.
3. Optionally select the crop and answer language. **Capture & analyse now** requests a JPEG from the configured camera on the backend, validates the image and sends it to your existing Gemini API. A result shows the original photo, possible disease or cause, observations and next checks.
4. Choose an interval and click **Start auto scan**. It immediately captures one photo, then waits for the selected interval after each completed scan. No overlapping scans are scheduled. Press **Stop auto scan** to stop future scans. Automatic scanning stops if the page is left, a request fails, or Gemini is unavailable. An in-flight server request may finish even after stopping.
5. The last six scans are available on the open page and the user can save any selected photo. The feature does not persist photos to Supabase or start a background service when the browser is closed.

The backend only contacts the single configured local camera IP (no redirects or caller-supplied URLs), checks authenticated sessions, and limits JPEG size to 4 MB. Direct MJPEG is unencrypted and the stock ESP32 CameraWebServer is generally accessible to devices on that LAN: keep it on a trusted private network; never forward the camera ports to the internet. The live stream itself is not sent to Gemini; each selected JPEG snapshot is sent for analysis. Gemini usage counts toward your provider quota/billing.

The photo assessment is not a definitive diagnosis and does not certify that plants are healthy. Confirm suspected diseases with a local agriculture specialist before treatment.

## Tests

```powershell
python -m unittest discover -s tests -v
```

Automated backend tests use fake JPEGs, mocked network responses and mocked Gemini results. Physical camera connection, browser streaming and configured Gemini image requests must be tested on the user's LAN.
