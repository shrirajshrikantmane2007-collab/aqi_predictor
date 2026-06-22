# AQI Predictor

A Flask + machine-learning dashboard for forecasting Air Quality Index from pollutant and weather readings.

## Features

- ML-backed AQI prediction using `aqi_model.pkl`
- Interactive dashboard with AQI category, health guidance, and pollutant summary
- Stable 14-day analytics trend for demo consistency
- India AQI map visualization with deterministic demo-grid readings
- Frontend fallback estimate if the backend is unavailable

## Run Locally

```bash
pip install -r requirements.txt
python app.py
```

Open:

```text
http://127.0.0.1:5000
```

## Model Inputs

The backend expects these features:

- PM10
- NO
- NO2
- NOx
- NH3
- SO2
- CO
- Temperature
- Humidity
- Wind Speed
- Pressure

`PM2.5` is displayed in the UI for context and local sub-index estimation, but the trained backend model excludes it based on the notebook training setup.

## Notes

- `data.csv` contains the training dataset used by `_03_ModelPrep.ipynb`.
- The map is a demo visualization unless a live AQI API is connected in `fetchLiveAQIByCoords()`.
- For local hackathon demo use, keep Flask running while presenting.
