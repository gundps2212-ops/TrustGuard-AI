# TrustGuard AI — React + FastAPI Edition

This migration adds a React + TypeScript frontend and a FastAPI API while retaining the existing Python AI modules and Supabase project.

## Architecture
- `frontend/`: React, Vite, TypeScript, Recharts, Framer Motion and Lucide.
- `backend/main.py`: FastAPI endpoints.
- `modules/`: existing AI, retrieval, scoring, PDF and Supabase modules. These remain in place.
- Supabase remains the authentication provider and PostgreSQL report store. No database migration is required for this frontend/API migration.

## Run locally
1. Create a Python virtual environment at the repository root.
2. Install existing project dependencies: `pip install -r requirements.txt`.
3. Install API dependencies: `pip install -r backend/requirements.txt`.
4. Copy the existing root `.env.example` values into a root `.env` file (never commit secrets). Keep the existing Supabase URL and publishable key.
5. Set `CORS_ORIGINS=http://localhost:5173` in the root `.env`.
6. Start the API from the repository root: `uvicorn backend.main:app --reload --port 8000`.
7. In another terminal: `cd frontend && npm install && npm run dev`.
8. Open `http://localhost:5173`. API docs: `http://localhost:8000/docs`.

## API routes
- `GET /api/health`
- `POST /api/auth/register`
- `POST /api/auth/login`
- `GET /api/auth/me`
- `POST /api/verify` — Gemini answer (or supplied answer), claim extraction, optional Tavily evidence, Gemini verification, optional NLI, Trust Score V2 and Supabase save.
- `POST /api/verify/pdf` — PDF-backed verification using the existing PDF reader and FAISS + BM25 hybrid retrieval.
- `GET /api/history` — authenticated Supabase verification history.

## Security notes
- The browser receives only the Supabase user's access and refresh tokens. Never expose a Supabase service-role key or AI provider keys in the frontend.
- API requests require the user's bearer access token and refresh token header; report access remains scoped by the existing Supabase authenticated client and RLS.
- The frontend stores the Supabase session in localStorage for this first migration. For production, prefer secure, httpOnly cookies and add rate limiting, request-size limits, HTTPS, and structured server-side logging.
- The dashboard trend chart currently displays clearly-labelled illustrative sample data; replace it with date-grouped history once the database query includes the required aggregation.
- PDF verification is an API endpoint; wire a drag-and-drop uploader into the UI as a follow-up.


## Agriculture AI workspace

The new Agriculture chatbot is an authenticated React page alongside AI verification and verification history. It keeps the original Supabase and verification modules; no database migration is needed. The frontend now uses a neutral cream, sage and forest-green palette.

### Configure providers
Use the repository root `.env`. Reuse your existing `GEMINI_API_KEY`, `GROQ_API_KEY`, and `OPENAI_API_KEY`. Each key and enabled model is subject to its own provider limits and charges. The optional `GEMINI_MODEL_NAME`, `GROQ_MODEL_NAME`, and `OPENAI_MODEL_NAME` settings allow overrides for model availability. Auto tries the providers in sequence; a photo request only uses Gemini. No keys belong in the frontend.

### Agricultural data
- **Open-Meteo**: Forecast temperature, precipitation, winds, reference evapotranspiration and modelled shallow soil moisture. Location search uses Indian city/town names via Open-Meteo Geocoding. The selected location is shown with returned data; verify it matches your farm. See https://open-meteo.com/en/docs and https://open-meteo.com/en/docs/geocoding-api. Public endpoint usage is subject to provider terms.
- **NASA POWER**: Recent historical daily regional climate estimates (temperature, precipitation and solar energy). See https://power.larc.nasa.gov/docs/services/api/temporal/daily/. This is not a field sensor or a forecast.
- **AGMARKNET / data.gov.in**: Reported mandi prices. Create your own API key at https://data.gov.in/ and put it in `DATA_GOV_API_KEY` (optional). Enter matching English state, commodity and optionally district. See https://data.gov.in/resource/current-daily-price-various-commodities-various-markets-mandi. Check each record's arrival date. The API resource ID is `9ef84268-d588-465a-a308-a864a43d0070`.

The user selects which data sources to query. Each source has a success, missing-input, empty or unavailable status. The AI receives actual returned rows, rather than invented live prices or forecasts. The chatbot answers in English, Marathi or Hindi, supports plant photo uploads (JPG/PNG/WebP, up to 4 MB), offers a model selector, and can send an answer to the existing verification form. A photo-based result is tentative; seek local agronomic advice and laboratory tests when needed. No automatic fact-verification score is claimed for chat responses.

### New API
`POST /api/agriculture/chat` requires the same Supabase authentication headers as existing protected endpoints. JSON fields:
- `question`, `language` (English, Marathi, Hindi), `provider` (Auto, Gemini, Llama, OpenAI GPT)
- optional `location`, `state`, `district`, `commodity`
- `sources`: selected IDs from weather, climate, market
- `history`: up to eight user/assistant messages
- optional `photo`: validated image data URL (max 4 MB decoded)

The response contains answer, provider/model, status, unavailable provider attempts, and structured source records. Chat history is scoped to a user and kept in browser session storage, not Supabase; image bytes are not saved there. On explicit photo upload, Gemini receives the image for analysis. Clear chat removes this tab's stored history.

### Test
From the repository root:
```powershell
python -m unittest discover -s tests -v
cd frontend
npm install
npm run build
```
Unit tests mock data services and AI providers. Live API, Supabase login and browser/mobile behavior must also be tested with real configured keys.


## ESP32-CAM plant monitor

The camera area at the top of the combined **Robot & camera** page provides real local MJPEG video, JPEG capture, Gemini visual assessment, and opt-in repeating scans. Set `ESP32_CAM_IP` in the root .env and restart the API. The ESP32 must run the stock CameraWebServer exposing `/capture` on port 80 and `/stream` on port 81. See [ESP32-CAM setup and operation](hardware/ESP32_CAM_SETUP.md).

New authenticated endpoints: `GET /api/esp32/config` and `POST /api/esp32/scan` (optional crop, language). Camera snapshots are kept in browser page memory and sent to Gemini for analysis, not saved to Supabase. Use the feature only on a trusted local network.

## Agriculture robot drive

The authenticated **Robot & camera** page includes Wi-Fi manual and explicitly started automatic obstacle-avoidance drive, speed limits, Arduino-acknowledged ultrasonic distance and movement telemetry, stop/disarm, and the existing ESP32-CAM plant monitor on one screen. It targets an Arduino UNO with two L298N drivers and an ESP32 DevKit UART bridge (separate from the camera). The provided UNO firmware starts stopped; both modes use a short command timeout and the forward obstacle guard. Auto scans left/right while stopped and is capped at 40% PWM. See [robot wiring, firmware, configuration and hardware acceptance checklist](hardware/ROBOT_SETUP.md). Existing AI, agriculture chat, Supabase and camera endpoints remain unchanged.

## Dual UNO field monitoring

The robot now supports a separate Sensor UNO (flame, PIR, DHT11/DHT22, analog soil moisture, camera pan servo, soil probe servo) on the DevKit's other hardware UART. The motor UNO keeps ultrasonic/servo obstacle scanning and its original pin assignments. See [two-UNO setup and calibration](hardware/DUAL_UNO_SETUP.md). The DevKit default requires a fresh sensor-controller stow acknowledgment before movement; for motor-only bench setup with no probe, see the explicit option in the guide. Sensor values and servo acknowledgments appear below the drive controls on Robot & camera; missing sensor values are not fabricated. Upload the new DevKit and Sensor UNO sketches.

### Workspace language

Use the globe/language menu on the login page or in the dashboard header to switch between English, मराठी (Marathi) and हिंदी (Hindi). The selection is stored locally in the browser. The agriculture chatbot and plant assessment default to that language; each also has its own answer/result language selector. If a camera scan or auto-scan is already running, the new default is applied after the scan session stops. Existing AI responses, saved reports, live source data and unmatched server messages remain in their original language. No changes to ESP32 or Arduino firmware, API endpoints, or motor commands are required.

The combined robot workspace shows the live feed and captured plant photo/analysis first, capture and auto-scan settings next, and drive controls, telemetry, field sensors and servos below. On small screens the camera panels stack in the same order. While drive is enabled or stopping, a floating emergency stop is also available; it uses the existing stop/disarm command.
