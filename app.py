from pathlib import Path
import os
import logging
import pickle

from flask import Flask, jsonify, request, send_from_directory
from flask_cors import CORS
from werkzeug.serving import WSGIRequestHandler
import pandas as pd

try:
    import joblib
except ImportError:
    joblib = None

BASE_DIR = Path(__file__).resolve().parent
MODEL_CANDIDATES = [BASE_DIR / "aqi_model.pkl"]

# Columns used in _03_ModelPrep.ipynb:
# X = df.drop(columns=["aqi", "date", "pm2.5_(ug/m3)"])
FEATURE_COLUMNS = [
    "pm10_(ug/m3)",
    "no_(ug/m3)",
    "no2_(ug/m3)",
    "nox_(ppb)",
    "nh3_(ug/m3)",
    "so2_(ug/m3)",
    "co_(mg/m3)",
    "temp_(degree_c)",
    "rh_(%)",
    "ws_(m/s)",
    "bp_(mmhg)",
]

FIELD_ALIASES = {
    "PM10": "pm10_(ug/m3)",
    "NO": "no_(ug/m3)",
    "NO2": "no2_(ug/m3)",
    "NOX": "nox_(ppb)",
    "NH3": "nh3_(ug/m3)",
    "SO2": "so2_(ug/m3)",
    "CO": "co_(mg/m3)",
    "Temperature": "temp_(degree_c)",
    "Humidity": "rh_(%)",
    "WindSpeed": "ws_(m/s)",
    "BP": "bp_(mmhg)",
    "pm10": "pm10_(ug/m3)",
    "no": "no_(ug/m3)",
    "no2": "no2_(ug/m3)",
    "nox": "nox_(ppb)",
    "nh3": "nh3_(ug/m3)",
    "so2": "so2_(ug/m3)",
    "co": "co_(mg/m3)",
    "temperature": "temp_(degree_c)",
    "humidity": "rh_(%)",
    "windSpeed": "ws_(m/s)",
    "bp": "bp_(mmhg)",
}

app = Flask(__name__, static_folder=str(BASE_DIR), static_url_path="")
CORS(app)


def disable_file_watcher_noise():
    """Prevent Flask request logs from constantly touching watched .log files."""
    werkzeug_logger = logging.getLogger("werkzeug")
    werkzeug_logger.disabled = True
    werkzeug_logger.propagate = False
    WSGIRequestHandler.log_request = lambda *args, **kwargs: None


disable_file_watcher_noise()


def load_model():
    checked = []
    for model_path in MODEL_CANDIDATES:
        checked.append(str(model_path))
        if not model_path.exists() or model_path.stat().st_size == 0:
            continue

        if joblib is not None:
            try:
                return joblib.load(model_path), model_path.name
            except Exception:
                pass

        with model_path.open("rb") as file:
            return pickle.load(file), model_path.name

    raise FileNotFoundError("No usable model file found. Checked: " + ", ".join(checked))


model, loaded_model_name = load_model()


def get_category(aqi):
    if aqi <= 50:
        return "Good"
    if aqi <= 100:
        return "Satisfactory"
    if aqi <= 200:
        return "Moderate"
    if aqi <= 300:
        return "Poor"
    if aqi <= 400:
        return "Very Poor"
    return "Severe"


def build_input_frame(payload):
    row = {}

    for key, value in payload.items():
        target_key = FIELD_ALIASES.get(key, key)
        if target_key in FEATURE_COLUMNS:
            row[target_key] = value

    missing = [column for column in FEATURE_COLUMNS if column not in row]
    if missing:
        raise ValueError(f"Missing required fields: {', '.join(missing)}")

    numeric_row = {}
    for column in FEATURE_COLUMNS:
        try:
            numeric_row[column] = float(row[column])
        except (TypeError, ValueError):
            raise ValueError(f"{column} must be a number")

    return pd.DataFrame([numeric_row], columns=FEATURE_COLUMNS)


@app.route("/", methods=["GET"])
def index():
    return send_from_directory(BASE_DIR, "index.html")


@app.route("/health", methods=["GET"])
def health():
    return jsonify({
        "status": "ok",
        "model": loaded_model_name,
        "features": FEATURE_COLUMNS,
    })


@app.route("/predict", methods=["POST"])
def predict():
    try:
        payload = request.get_json(force=True) or {}
        input_df = build_input_frame(payload)
        prediction = model.predict(input_df)
        aqi = max(0, round(float(prediction[0]), 2))

        return jsonify({
            "aqi": aqi,
            "category": get_category(aqi),
        })
    except Exception as exc:
        return jsonify({"error": str(exc)}), 400


@app.route("/<path:filename>", methods=["GET"])
def static_files(filename):
    return send_from_directory(BASE_DIR, filename)


if __name__ == "__main__":
    app.run(debug=False, host="0.0.0.0", port=int(os.environ.get("PORT", 5000)))



