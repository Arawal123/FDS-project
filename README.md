# Bengaluru BBMP Wards 3D (deck.gl + FastAPI)

Production-ready local full-stack project that mirrors the deck.gl GeoJsonLayer Polygons 3D style with Bengaluru BBMP wards, using OpenStreetMap via MapLibre.

## Stack

- Frontend: React + Vite + deck.gl + MapLibre (`http://localhost:5173`)
- Backend: FastAPI + Python pipeline + SQLite (`http://localhost:8000`)
- Single-command local dev orchestration from root with `concurrently`

## Run

```bash
npm install
npm run dev
```

That is all you need.

`npm run dev` automatically handles:

- frontend dependency bootstrap (if needed)
- backend Python virtual environment creation (if needed)
- backend Python dependency installation (when `requirements.txt` changes)
- BBMP dataset download from DataMeet
- enrichment pipeline execution
- FastAPI startup on port `8000`
- Vite startup on port `5173`

## Data Source Credit

- DataMeet Municipal Spatial Data (BBMP wards):
  - Repository: `https://github.com/datameet/Municipal_Spatial_Data`
  - Source path used by pipeline: `Bangalore/BBMP.GeoJSON` (with automatic fallback to `Bangalore/BBMP.geojson`)

## deck.gl Inspiration Credit

- Official deck.gl example style replicated:
  - GeoJsonLayer (Polygons) example: `https://deck.gl/examples/geojson-layer-polygons`

## Visualization Features

- `GeoJsonLayer` with:
  - `extruded: true`
  - `wireframe: true`
  - `opacity: 0.8`
  - elevation: `sqrt(valuePerSqm) * 10`
- Diverging growth-based fill color scale
- Hover tooltip with ward name, `valuePerSqm`, `growth`, `zscore`, `cluster_id`
- Cinematic lighting via `LightingEffect` + material tuning
- Camera pitch initialized at 45
- Shift + drag rotate interaction support
- Growth legend and instruction text overlay
- MapLibre basemap (OpenStreetMap style, no tokens):
  - `https://basemaps.cartocdn.com/gl/positron-gl-style/style.json`

## Data Pipeline Metrics (`backend/pipeline/build_dataset.py`)

For each ward geometry:

1. `areaKm2`
- Geodesic polygon area from WGS84 using `pyproj.Geod`, stored in km².

2. `valuePerSqm` (proxy)
- Defensible area-based proxy:
  - smaller-than-median wards are scaled upward
  - larger-than-median wards are scaled downward
  - a mild center-distance factor is applied as a secondary urban accessibility signal
- This is a synthetic stand-in for real land/property guidance values.

3. `growth`
- Relative deviation from median:
  - `(valuePerSqm - median(valuePerSqm)) / median(valuePerSqm)`

4. `zscore`
- Standardized value per ward:
  - `(valuePerSqm - mean(valuePerSqm)) / std(valuePerSqm)`

5. `cluster_id`
- `KMeans(n_clusters=4)` on standardized feature space.

6. `gini`
- Gini coefficient over ward-level `valuePerSqm` distribution.

Outputs:

- Enriched GeoJSON: `backend/data/processed/bbmp_enriched.geojson`
- SQLite DB: `backend/app.db` table `wards_metrics`

## API

- `GET /api/geojson`
  - Returns enriched BBMP GeoJSON.
- `GET /api/insights`
  - Returns:
    - `top_10_by_value`
    - `top_10_by_growth`
    - `cluster_summary`
    - `gini`
    - `min_median_max`

## Replacing Proxy `valuePerSqm` with Real Guidance Data

When you have real ward-level guidance/property data:

1. Add ingestion in `backend/pipeline/build_dataset.py` (CSV/API/join table).
2. Join by stable key (`KGISWardID`, ward code, or official LGD ward mapping).
3. Replace the proxy formula with actual `valuePerSqm` values.
4. Recompute `growth`, `zscore`, clustering, and `gini` from the real values.
5. Keep endpoint schema unchanged so frontend works without UI rewrites.

## Project Structure

- `package.json`
- `backend/`
  - `main.py`
  - `pipeline/build_dataset.py`
  - `requirements.txt`
  - `app.db`
  - `data/raw/bbmp.geojson`
  - `data/processed/bbmp_enriched.geojson`
- `frontend/`
  - React + Vite deck.gl app