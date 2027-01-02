# Two Arduino UNOs + one ESP32 DevKit + separate ESP32-CAM

The ESP32 DevKit (classic ESP32, not C3/S2) uses two separate hardware UARTs, leaving USB Serial for logs. The ESP32-CAM remains a separate Wi-Fi camera with its existing sketch. The Motor UNO firmware is unchanged. Keep the HC-SR04 and its scanning servo on Motor UNO so obstacle avoidance can run locally even if sensor communications fail. The second UNO measures field sensors and operates the camera pan and soil probe servos.

## UART links

Disconnect motor/servo power and all UART wires during uploads. Use proper **5 V ↔ 3.3 V UART level translators on both links**, with common ground and suitable regulated supplies (not a raw motor battery). Never feed UNO 5 V TX directly into ESP32 GPIO. Each UNO has its own separate TX/RX connection; never tie two UNO TX outputs together. Use the labeled GPIO numbers, not physical board pin index.

| Link | Arduino UNO | ESP32 DevKit | Baud |
| --- | --- | --- | --- |
| Motor UNO TX | D1 TX | GPIO25 RX | 115200 |
| Motor UNO RX | D0 RX | GPIO26 TX | 115200 |
| Sensor UNO TX | D1 TX | GPIO32 RX | 9600 |
| Sensor UNO RX | D0 RX | GPIO33 TX | 9600 |
| Ground reference | Both UNO GND | DevKit GND | — |

Motor UNO connections stay as documented in [ROBOT_SETUP.md](ROBOT_SETUP.md). Do not remove its ultrasonic sensor or its obstacle-scan servo. UNO USB UART is shared with D0/D1; disconnect the translator wires for uploading each UNO, and do not use their Serial Monitors while both links are connected.

## Sensor UNO wiring (proposed/default)

| Module | Signal pin on Sensor UNO |
| --- | --- |
| Flame detector module digital DO | D2 |
| PIR motion sensor OUT | D3 |
| DHT11 / DHT22 DATA | D4 |
| Camera pan servo signal | D5 |
| Soil probe lift/lower servo signal | D6 |
| Analog soil moisture module AO | A0 |

Verify the exact module voltage/pinout and flame module active-level before powering. Assumes analog soil module, digital flame detector, digital PIR and DHT11 by default. DHT22 is also supported by changing `DHT_MODEL`. If using a bare DHT sensor, follow its datasheet for the data pull-up. Connect sensor GND to common ground and VCC to the module's rated regulated supply. Power the servos from a suitably rated regulated external supply with common ground, not UNO GPIO or the UNO/DevKit regulator; verify peak current and wiring. Keep the robot's accessible motor power cut-off. Do not connect a servo linkage until angles and direction are tested.

Install Arduino IDE libraries **Servo**, **DHT sensor library by Adafruit**, **Adafruit Unified Sensor**. Open `hardware/robot/UnoSensorController/UnoSensorController.ino`, select Arduino Uno, and upload. Change `DHT_MODEL` if DHT22, `FIRE_ACTIVE_LOW` after testing the module, and `PROBE_STOW` / `PROBE_DEPLOY` for your actual mechanism (default 20°/80° are *proposed* values, not verified geometry). Camera pan is limited to 20°–160°, home 90°. With linkage detached, confirm direction and travel limits. Reconnect only after calibration. Servos have no position feedback: reported angles are commands, not physically verified positions.

For soil percentage, record ADC readings for your actual dry and wet calibration references, then put them in `SOIL_DRY_RAW` and `SOIL_WET_RAW` (0–1023, different values). Until then, dashboard reports raw ADC and “Uncalibrated” when the probe is lowered; it does not invent a percentage. A moisture percentage is a relative calibration index, not laboratory volumetric water content. The PIR is shown as warming up for 45 seconds; verify actual warm-up time for your module. Invalid DHT readings show as unavailable. The flame indicator is advisory only, not a reliable fire safety system; do not test with an open flame near the robot or battery.

## DevKit / website

1. Re-upload updated `Esp32RobotBridge.ino` after entering your existing Wi-Fi name, password and same token. Keep secrets out of Git. No update to the Motor UNO or separate camera is necessary if they already run the preceding dual-mode firmware.
2. Reconnect UART links after powering off. Sensor UNO uses periodic telemetry, so its UART never waits for the Motor UNO. The bridge caches recent telemetry and sends servo commands asynchronously to avoid blocking the motor heartbeat.
3. Existing `.env` ROBOT_ESP32_IP / ROBOT_CONTROL_TOKEN / ROBOT_OPERATOR_EMAIL and camera IP remain the same unless the IP changed. Start backend and frontend as in ROBOT_SETUP.md, sign in and connect robot. Open Robot controls → Field sensors & servos. Both boards must be powered. Sensor readings, fire indication, PIR, camera pan and soil probe actions are displayed.
4. Stop and disarm the robot before servo commands. Wait at least 500 ms after the motor stop acknowledgment. Use the camera slider, or lower the soil probe; then raise/stow before driving. The UI marks a servo command pending until the Sensor UNO reports the matching acknowledgment, and probe commands additionally wait for the programmed settling period.
5. Default `REQUIRE_SENSOR_UNO=true` in the DevKit sketch: all non-stop drive commands are refused when Sensor UNO telemetry is stale/offline or the soil probe is not reported stowed. If you are temporarily bench-testing **only the old motor setup with the entire soil probe absent**, you may set `REQUIRE_SENSOR_UNO=false`. Restore true before installing the probe. The software interlock uses commanded position plus a timer, not a real limit switch; verify actual probe stow before driving. For a stronger physical interlock, add limit switches and a separate verified motor inhibit.

## Acceptance tests (wheels raised, linkage detached, motor power cut off until electrical checks pass)

- Check that both links report valid data independently. Unplug Sensor UNO or disconnect UART: sensor values become unavailable and drive is refused; STOP still works.
- Verify raw soil readings, DHT and PIR, flame signal polarity in safe conditions, 2 servo angles. Observe pending then acknowledgment; unplug UART during a command and verify it doesn't report success.
- Lower probe while stopped, confirm drive is refused. Raise/stow, confirm settled acknowledgment and visually check position; only then test drive. No servo command should be accepted during Manual moving or Auto active.
- Test Manual and Auto, stop, Wi-Fi loss and obstacle avoidance as before. Ensure sensor requests do not keep motion alive. Device codes are not safety-rated. Never operate unattended.

### New APIs & serial protocol

Authenticated FastAPI `GET /api/robot/sensors`, `POST /api/robot/servo` (device `camera` value 20–160 or `probe` value 0=stow, 1=deploy and epoch-ms `sequence`). DevKit `GET /sensors/status`, `POST /sensors/servo`; same server-side token. The second UNO sends `T,<last_ack>,<temp10|-9999>,<hum10|-9999>,<ADC>,<percent|-1>,<fire 0/1>,<PIR -1/0/1>,<camera angle>,<probe angle>,<stowed 0/1>,<sample ready 0/1>`. `C,<id>,C|P,<value>` is a bounded servo command. No motor commands on this UART. No new GSM/mobile notification service or cloud history is included; dashboard alerts are local browser indications.

References: [ESP32 Arduino UART API](https://docs.espressif.com/projects/arduino-esp32/en/latest/libraries/serial.html), [Espressif 3.3 V serial guidance](https://docs.espressif.com/projects/esptool/en/latest/esp32/esptool/serial-connection.html), [Adafruit DHT Arduino library setup](https://learn.adafruit.com/dht/using-a-dhtxx-sensor-with-arduino).
