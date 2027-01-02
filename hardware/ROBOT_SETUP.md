# TrustGuard robot drive — Arduino UNO + ESP32 DevKit + ESP32-CAM

This is **manual and automatic obstacle-avoidance firmware** using your existing motor wiring. Save your previous UNO sketch first. The robot always boots stopped; choose Manual or Automatic on the website. No additional switch or wiring is required. The existing camera sketch is unchanged. Manual is limited to 20–65% PWM, Automatic to 20–40% PWM, and both require short renewable commands. A PWM percentage is not measured wheel speed. Forward motion is inhibited when the front ultrasonic sensor reads 35 cm or less, or provides no valid echo; reverse and turns have no obstacle coverage. This is not a safety-rated robot controller.

## 1. Hardware and wiring (existing pin assignment from supplied UNO sketch)

The assumption is an Arduino UNO R3 (5 V logic), a classic ESP32 DevKit with GPIO25/26, two standard L298N dual-channel driver modules, four DC motors, an HC-SR04 and a servo holding the sensor. The pin assignment below matches the supplied Arduino sketch; existing motor, sensor and servo wiring can remain unchanged if it matches that sketch. Do not change or connect wiring while powered. One L298N drives the **two left motors**, the other the **two right motors**; each motor gets its own output channel. Do **not** connect driver motor outputs together.

| Driver input | Left L298N (Driver 1) — UNO pin | Right L298N (Driver 2) — UNO pin |
| --- | --- | --- |
| ENA | D3 | D6 |
| IN1 | D2 | D9 |
| IN2 | D4 | D10 |
| IN3 | D7 | D12 |
| IN4 | D8 | D13 |
| ENB | D5 | D11 |
| GND | GND | GND |

Remove the ENA/ENB enable jumpers **before** connecting PWM. Install external 10 kΩ pulldowns from each independent enable line to GND so motors remain disabled during reset. Do not bridge the two drivers' onboard regulator outputs. Check voltage, stall current, module cooling, fusing and motor supply against the actual parts. Power the motors from their correctly rated, fused supply, not UNO or ESP32 pins. Fit an accessible physical motor-power cut-off. Use a suitable regulated logic supply and regulated servo supply, with common ground. Never connect a raw 12/15 V supply to a 5 V or 3.3 V pin. Verify polarity and measured voltage before connecting boards.

| Sensor or link | Connection |
| --- | --- |
| HC-SR04 TRIG / ECHO | UNO A1 / A2 |
| HC-SR04 VCC / GND | regulated 5 V / common GND |
| Servo signal | UNO A0 |
| Servo power | suitable regulated supply rated for servo peak current; common ground |
| UNO D1 TX → DevKit GPIO25 RX | **through a 5 V-to-3.3 V UART level translator** |
| DevKit GPIO26 TX → UNO D0 RX | through a 3.3 V-to-5 V UART level translator |
| DevKit GND → UNO GND | common reference |

Use a proper UART level translator with both supply rails. UNO digital outputs are 5 V; never feed a 5 V signal directly into ESP32 GPIO. D0/D1 are also the UNO USB programming UART: disconnect both serial signal wires when uploading UNO firmware, do not use UNO Serial Monitor while the bridge is operating, and avoid USB serial activity during driving. Keep the camera on its own stable supply; no changes to its pins or firmware. In Manual, the ultrasonic sensor is held facing forward at servo position 90; in Auto it scans 150/30 degrees while stopped. Align it physically and verify left/right orientations. With a clear target within range, confirm the displayed distance before enabling movement. No echo is treated as blocked, even in open space.

Sources: [Arduino UNO Rev3](https://store.arduino.cc/products/arduino-uno-rev3/), [ESP32 UART API](https://docs.espressif.com/projects/arduino-esp32/en/latest/api/serial.html), [L298 datasheet](https://www.st.com/resource/en/datasheet/l298.pdf).

## 2. Upload the sketches

1. Disconnect the motor power supply and lift the robot securely so no wheels can drive it away. Disconnect UNO D0/D1 from ESP32.
2. In Arduino IDE, open `hardware/robot/UnoMotorController/UnoMotorController.ino`, select **Arduino Uno** and its actual COM port, then upload. Install Arduino's Servo library if missing. This sketch replaces the running UNO program; your old automatic reverse/left/right obstacle-avoidance routine remains separate if backed up. It uses the same motor and sensor pins, but the UART is now 115200 baud (not the old 9600 debug UART). The new Automatic mode uses non-blocking servo sweeps and motor states; it never starts at boot. Upload updated firmware to BOTH boards because the serial acknowledgment format changed.
3. Open `hardware/robot/Esp32RobotBridge/Esp32RobotBridge.ino`. Select your actual ESP32 DevKit board/port. Set `WIFI_NAME`, `WIFI_PASSWORD` to the same 2.4 GHz Wi-Fi/hotspot as your PC and camera. Generate a random token locally (PowerShell):

   ```powershell
   python -c "import secrets; print(secrets.token_hex(24))"
   ```

   Copy it into `ROBOT_TOKEN` in your local sketch. Do not push a copy containing your Wi-Fi credentials or token to GitHub. Upload to DevKit. Open **its** Serial Monitor at 115200 baud and note `Robot bridge IP: ...` (this is **not** the camera IP). Reconnect the UART level translator wires with power disconnected.

## 3. Configure the TrustGuard backend

Edit the root `.env` (do not overwrite your existing Supabase or AI settings):

```env
ROBOT_ESP32_IP=DEVKIT_PRIVATE_IPV4
ROBOT_CONTROL_TOKEN=YOUR_GENERATED_TOKEN
ROBOT_OPERATOR_EMAIL=YOUR_WORKING_TRUSTGUARD_LOGIN_EMAIL
ESP32_CAM_IP=YOUR_EXISTING_CAMERA_IP
```

Replace example values. The bridge uses port 80, `/status` and `/command`. The existing camera uses different endpoints on its own IP. All robot requests require a Supabase session for the configured operator and a server-side bridge secret. Do not expose the DevKit HTTP server or FastAPI to the internet; use only on a trusted private LAN. Plain HTTP does not encrypt the token, so do not share this network with untrusted devices. Only one operator, one backend process (default Uvicorn), and one browser tab should drive this robot; a motor pulse is bounded on the UNO, not by the browser.

Restart backend and frontend in separate terminals:

```powershell
cd D:\study\TrustGuard-AI-Agri
python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

```powershell
cd D:\study\TrustGuard-AI-Agri\frontend
npm run dev
```

Open `http://localhost:5173`, sign in, and choose **Robot controls**. Click **Connect robot**; the connection is considered online only after an Arduino stop acknowledgment. Check front distance. Select **Manual**, click **Enable drive**, and hold an arrow button or W/A/S/D; releasing sends stop. Or select **Automatic** and explicitly click **Start automatic**. The Arduino checks front distance, briefly reverses once per obstacle, scans left/right, and turns toward a measured clear side. Invalid readings or both sides blocked cause stop/wait. Selecting the other mode first stops and disarms the robot. Escape, emergency stop, lost window focus, navigating away, or lost connection stops both modes. The Arduino accepts separate start and keepalive commands — a delayed heartbeat alone cannot restart Auto. The initial Auto start also requires a heartbeat before any motor movement. Keep a physical stop within reach. Camera live view, capture and opt-in automatic disease scanning remain below the controller. Do not attempt to use the video stream as the sole aid for driving; it may lag.

## 4. Hardware acceptance checklist (do before floor testing)

- Motors disabled at startup, when resetting each board and when the browser is closed. Use wheel stands and a physical motor power switch.
- With motor supply off, check UART acknowledgment and ultrasonic distance on the dashboard. Verify wrong token and unconfigured email cannot control it.
- Restore motor power with wheels raised, at 20% PWM. Verify forward, left, right, reverse and stop. If a side is reversed, turn power off and change its INVERT constant or motor polarity. If one motor on a side is reversed, correct that motor's output polarity. Verify actual wiring matches the code.
- Verify no motion until enabled; release and check wheels stop. Disable browser Wi-Fi during a short pulse and check motion ceases within the configured 650 ms timeout plus normal sensor/loop latency, then physically cut power if it does not. A motor may coast after its enable is low; time/distance to rest depends on the hardware. Verify camera or AI requests cannot move the motors. Verify Auto starts only after Start automatic, switches OFF with Stop, and does not restart after Wi-Fi loss or a power cycle. Test side-scan decisions with wheels raised and simulated obstacles.
- Place a clear obstacle within 35 cm of the forward sensor and test that the Arduino refuses forward motion; unplug the sensor and test again. Do not use this threshold as a guarantee against collisions. Test reverse/turn only in a clear space under direct supervision.
- After the above checks, test slowly in a clear controlled area. Automatic is available only after deliberate website start; never leave it unattended.

## Protocol and APIs

`GET /api/robot/config`, `GET /api/robot/status`, `POST /api/robot/command` (JSON direction, speed and increasing epoch-millisecond `sequence`; stale movement is refused). `auto_start` and `auto_keepalive` are separate command values (max 40% PWM); `stop` exits both modes. All target only the configured private IPv4. Arduino serial protocol: `M,<id>,F|B|L|R|S|A|H,<speed>` for one bounded pulse or stop; `Q,<id>` for current telemetry; matching response `S,<id>,<direction>,<speed>,<distance_cm or -1>,<blocked 0/1>,<mode M/A>,<phase code>`. Motor timeout, obstacle decisions and movement sequencing run locally on the UNO. Both modes require the website heartbeat; no standalone offline movement is enabled. No implicit AI motor control.

## Two-UNO upgrade

If you have installed the second UNO, use the [two-Arduino sensor and servo setup](DUAL_UNO_SETUP.md). The current DevKit firmware defaults to requiring Sensor UNO telemetry and a stowed soil probe before allowing drive. The Motor UNO sketch and pins remain unchanged.
