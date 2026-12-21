import base64
import io
import os
import unittest
from unittest.mock import patch

from modules import agriculture as ag


class AgricultureTests(unittest.TestCase):
    def test_forecast_rows_and_nulls(self):
        sample = {"daily": {"time": ["2026-12-22"], "temperature_2m_max": [29], "precipitation_sum": [0]},
                  "hourly": {"time": ["2026-12-22T12:00"], "soil_moisture_3_to_9cm": [0.2]}}
        with patch.object(ag, "get_json", return_value=sample):
            result = ag.weather_data({"latitude": 18.15, "longitude": 74.58, "name": "Baramati"})
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["rows"][0]["Precipitation mm"], 0)
        self.assertIsNone(result["rows"][0]["Low °C"])
        self.assertIn("0.2 m³/m³", result["detail"])

    def test_market_filters_and_secret(self):
        payload = {"records": [{"state": "Maharashtra", "district": "Pune", "commodity": "Onion", "modal_price": "1000", "arrival_date": "21/12/2026"}, {"state": "Karnataka", "commodity": "Onion"}]}
        with patch.dict(os.environ, {"DATA_GOV_API_KEY": "private-test-key"}), patch.object(ag, "get_json", return_value=payload) as request:
            result = ag.market_data("Maharashtra", "Pune", "Onion")
            self.assertEqual(request.call_args.args[1]["filters[commodity]"], "Onion")
        self.assertEqual(len(result["rows"]), 1)
        self.assertEqual(result["rows"][0]["Modal ₹/quintal"], "1000")
        self.assertNotIn("private-test-key", str(result))

    def test_market_missing_key(self):
        with patch.dict(os.environ, {"DATA_GOV_API_KEY": ""}):
            self.assertEqual(ag.market_data("Maharashtra", "", "Onion")["status"], "unavailable")

    def test_climate_units_and_sentinel(self):
        payload = {"properties": {"parameter": {"ALLSKY_SFC_SW_DWN": {"20261201": 12, "20261202": -999}}},
                   "parameters": {"ALLSKY_SFC_SW_DWN": {"units": "MJ/m^2/day"}}}
        with patch.object(ag, "get_json", return_value=payload):
            result = ag.climate_data({"latitude": 18.15, "longitude": 74.58, "name": "Baramati"})
        self.assertEqual(result["rows"][0]["Solar energy (MJ/m^2/day)"], 12)
        self.assertEqual(len(result["rows"]), 1)

    def test_missing_location(self):
        result = ag.gather_sources(["weather", "climate"], "", "", "", "")
        self.assertEqual([s["status"] for s in result], ["needs_input", "needs_input"])

    def test_source_failure_is_not_fabricated(self):
        with patch.object(ag, "locate", side_effect=RuntimeError("network error")):
            result = ag.gather_sources(["weather"], "Pune", "", "", "")
        self.assertEqual(result[0]["status"], "unavailable")
        self.assertEqual(result[0]["rows"], [])

    def test_auto_provider_fallback(self):
        args = ("How to water tomatoes?", [], "Marathi", "Auto", "", "", "", "", [])
        with patch.object(ag, "generate", side_effect=[RuntimeError("key secret"), ("Test response", "llama")]):
            result = ag.agriculture_chat(*args)
        self.assertEqual(result["provider"], "Llama")
        self.assertEqual(result["attempts"], ["Gemini"])
        self.assertNotIn("key secret", str(result))

    def test_no_ai_provider_available(self):
        with patch.object(ag, "generate", side_effect=RuntimeError("server key secret")):
            result = ag.agriculture_chat("Crop?", [], "English", "OpenAI GPT", "", "", "", "", [])
        self.assertEqual(result["status"], "unavailable")
        self.assertNotIn("server key secret", str(result))

    def test_photo_validation(self):
        with self.assertRaises(ValueError):
            ag.decode_image("data:image/png;base64,invalid")
        from PIL import Image
        buf = io.BytesIO()
        Image.new("RGB", (10, 10)).save(buf, format="PNG")
        encoded = base64.b64encode(buf.getvalue()).decode()
        image = "data:image/png;base64," + encoded
        self.assertEqual(ag.decode_image(image)[1], "image/png")
        with self.assertRaises(ValueError):
            ag.decode_image("data:image/jpeg;base64," + encoded)
        with self.assertRaises(ValueError):
            ag.agriculture_chat("Photo?", [], "English", "Llama", "", "", "", "", [], image)

if __name__ == "__main__":
    unittest.main()
