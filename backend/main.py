from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from statistics import median
from typing import Any

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from pipeline.build_dataset import (
    build_dataset,
    compute_linear_regression,
    gini_coefficient,
    inequality_shares,
)

BASE_DIR = Path(__file__).resolve().parent
PROCESSED_PATH = BASE_DIR / "data" / "processed" / "bbmp_enriched.geojson"
DB_PATH = BASE_DIR / "app.db"

REQUIRED_DB_COLUMNS = {
    "ward_id",
    "ward_name",
    "area_km2",
    "distance_km",
    "centroid_lon",
    "centroid_lat",
    "value_per_sqm",
    "growth",
    "zscore",
    "cluster_id",
    "cluster_name",
    "significance_class",
    "significance_z",
    "significance_p",
    "gini",
    "updated_at",
}

app = FastAPI(title="BBMP Wards 3D API", version="1.1.1")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def query_rows(query: str, params: tuple[Any, ...] = ()) -> list[dict[str, Any]]:
    with sqlite3.connect(DB_PATH) as connection:
        connection.row_factory = sqlite3.Row
        rows = connection.execute(query, params).fetchall()
    return [dict(row) for row in rows]


def _processed_geojson_is_valid() -> bool:
    if not PROCESSED_PATH.exists():
        return False

    try:
        payload = json.loads(PROCESSED_PATH.read_text(encoding="utf-8"))
    except Exception:
        return False

    if payload.get("type") != "FeatureCollection":
        return False

    features = payload.get("features")
    return isinstance(features, list) and len(features) > 0


def _database_schema_is_valid() -> bool:
    if not DB_PATH.exists():
        return False

    try:
        with sqlite3.connect(DB_PATH) as connection:
            table_exists = connection.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='wards_metrics'"
            ).fetchone()
            if not table_exists:
                return False

            rows = connection.execute("PRAGMA table_info(wards_metrics)").fetchall()
            existing_columns = {row[1] for row in rows}
            if not REQUIRED_DB_COLUMNS.issubset(existing_columns):
                return False

            count_row = connection.execute("SELECT COUNT(*) FROM wards_metrics").fetchone()
            return bool(count_row and count_row[0] > 0)
    except sqlite3.Error:
        return False


def ensure_dataset(force_rebuild: bool = False) -> None:
    if force_rebuild or not (_processed_geojson_is_valid() and _database_schema_is_valid()):
        build_dataset()


def safe_operation(operation):
    try:
        ensure_dataset()
        return operation()
    except Exception:
        # One automatic rebuild attempt avoids stale/corrupt local state causing repeated 500s.
        ensure_dataset(force_rebuild=True)
        return operation()


@app.on_event("startup")
def startup_event() -> None:
    ensure_dataset()


@app.get("/api/geojson")
def api_geojson() -> dict[str, Any]:
    def _load_geojson() -> dict[str, Any]:
        return json.loads(PROCESSED_PATH.read_text(encoding="utf-8"))

    return safe_operation(_load_geojson)


@app.get("/api/insights")
def api_insights() -> dict[str, Any]:
    def _load_insights() -> dict[str, Any]:
        ranking_columns = """
            ward_id,
            ward_name,
            area_km2,
            distance_km,
            centroid_lon,
            centroid_lat,
            value_per_sqm,
            growth,
            zscore,
            cluster_id,
            cluster_name,
            significance_class
        """

        top_10_value = query_rows(
            f"""
            SELECT {ranking_columns}
            FROM wards_metrics
            ORDER BY value_per_sqm DESC
            LIMIT 10
            """
        )
        bottom_10_value = query_rows(
            f"""
            SELECT {ranking_columns}
            FROM wards_metrics
            ORDER BY value_per_sqm ASC
            LIMIT 10
            """
        )
        top_10_growth = query_rows(
            f"""
            SELECT {ranking_columns}
            FROM wards_metrics
            ORDER BY growth DESC
            LIMIT 10
            """
        )
        bottom_10_growth = query_rows(
            f"""
            SELECT {ranking_columns}
            FROM wards_metrics
            ORDER BY growth ASC
            LIMIT 10
            """
        )

        cluster_summary = query_rows(
            """
            SELECT
                cluster_id,
                cluster_name,
                COUNT(*) AS ward_count,
                ROUND(AVG(value_per_sqm), 2) AS avg_value,
                ROUND(AVG(growth), 4) AS avg_growth,
                ROUND(AVG(area_km2), 4) AS avg_area_km2,
                ROUND(AVG(distance_km), 3) AS avg_distance_km
            FROM wards_metrics
            GROUP BY cluster_id, cluster_name
            ORDER BY avg_value DESC
            """
        )
        for row in cluster_summary:
            row["avg_value_per_sqm"] = row["avg_value"]

        significance_counts = query_rows(
            """
            SELECT
                SUM(CASE WHEN significance_class = 'hotspot_95' THEN 1 ELSE 0 END) AS total_hotspots,
                SUM(CASE WHEN significance_class = 'coldspot_95' THEN 1 ELSE 0 END) AS total_coldspots
            FROM wards_metrics
            """
        )[0]

        value_rows = query_rows("SELECT value_per_sqm, distance_km FROM wards_metrics ORDER BY value_per_sqm")
        values = [row["value_per_sqm"] for row in value_rows]
        distances = [row["distance_km"] for row in value_rows]

        gini = round(gini_coefficient(values), 6) if values else 0.0
        top_10_percent_share, bottom_50_percent_share = inequality_shares(values)

        regression_raw = compute_linear_regression(distances, values)
        regression = {
            "slope": round(regression_raw["slope"], 6),
            "intercept": round(regression_raw["intercept"], 6),
            "correlation": round(regression_raw["correlation"], 6),
            "r2": round(regression_raw["r2"], 6),
        }

        min_median_max = {
            "min": round(min(values), 2) if values else 0.0,
            "median": round(float(median(values)), 2) if values else 0.0,
            "max": round(max(values), 2) if values else 0.0,
        }

        return {
            "top_10_by_value": top_10_value,
            "top_10_by_growth": top_10_growth,
            "cluster_summary": cluster_summary,
            "gini": gini,
            "min_median_max": min_median_max,
            "top_10_value": top_10_value,
            "bottom_10_value": bottom_10_value,
            "top_10_growth": top_10_growth,
            "bottom_10_growth": bottom_10_growth,
            "total_hotspots": int(significance_counts.get("total_hotspots") or 0),
            "total_coldspots": int(significance_counts.get("total_coldspots") or 0),
            "regression": regression,
            "top_10_percent_share": round(top_10_percent_share, 6),
            "bottom_50_percent_share": round(bottom_50_percent_share, 6),
        }

    return safe_operation(_load_insights)


@app.get("/healthz")
def healthz() -> dict[str, str]:
    return {"status": "ok"}