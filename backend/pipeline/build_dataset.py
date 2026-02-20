from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np
import requests
from esda.getisord import G_Local
from libpysal.weights import KNN
from pyproj import Geod
from sklearn.cluster import KMeans
from sklearn.preprocessing import StandardScaler

RAW_URLS = (
    "https://raw.githubusercontent.com/datameet/Municipal_Spatial_Data/master/Bangalore/BBMP.GeoJSON",
    "https://raw.githubusercontent.com/datameet/Municipal_Spatial_Data/master/Bangalore/BBMP.geojson",
)
BASE_DIR = Path(__file__).resolve().parents[1]
RAW_PATH = BASE_DIR / "data" / "raw" / "bbmp.geojson"
PROCESSED_PATH = BASE_DIR / "data" / "processed" / "bbmp_enriched.geojson"
DB_PATH = BASE_DIR / "app.db"

GEOD = Geod(ellps="WGS84")
VIDHANA_SOUDHA = (77.5913, 12.9797)  # lon, lat
CLUSTER_COUNT = 4

WARD_NAME_KEYS = (
    "KGISWardName",
    "WARD_NAME",
    "ward_name",
    "Ward_Name",
    "WARDNAME",
    "NAME",
    "Name",
    "name",
    "area_name",
)
WARD_ID_KEYS = (
    "KGISWardID",
    "KGISWardNo",
    "KGISWardCode",
    "WARD_NO",
    "ward_no",
    "WARDNO",
    "WARD_ID",
    "ward_id",
    "id",
    "ID",
)


def download_raw_geojson() -> None:
    RAW_PATH.parent.mkdir(parents=True, exist_ok=True)
    errors: list[str] = []

    for raw_url in RAW_URLS:
        try:
            response = requests.get(raw_url, timeout=120)
            response.raise_for_status()
            RAW_PATH.write_bytes(response.content)
            return
        except requests.RequestException as exc:
            errors.append(f"{raw_url} -> {exc}")

    joined_errors = "; ".join(errors)
    raise RuntimeError(f"Unable to download BBMP GeoJSON. {joined_errors}")


def _iter_points(coordinates: Any):
    if not coordinates:
        return

    if isinstance(coordinates, (list, tuple)) and coordinates:
        first = coordinates[0]
        if isinstance(first, (int, float)) and len(coordinates) >= 2:
            yield float(coordinates[0]), float(coordinates[1])
        else:
            for item in coordinates:
                yield from _iter_points(item)


def geometry_area_sq_m(geometry: dict[str, Any]) -> float:
    geometry_type = geometry.get("type")
    coordinates = geometry.get("coordinates") or []

    if geometry_type == "Polygon":
        polygons = [coordinates]
    elif geometry_type == "MultiPolygon":
        polygons = coordinates
    else:
        return 1.0

    total_area = 0.0

    for polygon in polygons:
        if not polygon:
            continue

        exterior = polygon[0]
        if len(exterior) < 3:
            continue

        lons = [point[0] for point in exterior]
        lats = [point[1] for point in exterior]
        exterior_area, _ = GEOD.polygon_area_perimeter(lons, lats)

        polygon_area = abs(exterior_area)
        for hole in polygon[1:]:
            if len(hole) < 3:
                continue
            hole_lons = [point[0] for point in hole]
            hole_lats = [point[1] for point in hole]
            hole_area, _ = GEOD.polygon_area_perimeter(hole_lons, hole_lats)
            polygon_area -= abs(hole_area)

        total_area += max(polygon_area, 0.0)

    return max(total_area, 1.0)


def geometry_centroid(geometry: dict[str, Any]) -> tuple[float, float]:
    points = list(_iter_points(geometry.get("coordinates") or []))
    if not points:
        return VIDHANA_SOUDHA

    lon = sum(point[0] for point in points) / len(points)
    lat = sum(point[1] for point in points) / len(points)
    return float(lon), float(lat)


def distance_to_cbd_km(lon: float, lat: float) -> float:
    _, _, distance_m = GEOD.inv(lon, lat, VIDHANA_SOUDHA[0], VIDHANA_SOUDHA[1])
    return float(distance_m / 1000.0)


def pick_property(properties: dict[str, Any], keys: tuple[str, ...], default: str) -> str:
    for key in keys:
        value = properties.get(key)
        if value is None:
            continue
        text = str(value).strip()
        if text:
            return text
    return default


def gini_coefficient(values: list[float]) -> float:
    array = np.asarray(values, dtype=float)
    array = array[np.isfinite(array)]
    if array.size == 0:
        return 0.0

    min_value = float(array.min())
    if min_value < 0:
        array = array - min_value

    total = float(array.sum())
    if total == 0:
        return 0.0

    array.sort()
    index = np.arange(1, array.size + 1)
    gini = float(((2 * index - array.size - 1) * array).sum() / (array.size * total))
    return gini


def inequality_shares(values: list[float] | np.ndarray) -> tuple[float, float]:
    array = np.asarray(values, dtype=float)
    array = array[np.isfinite(array)]
    if array.size == 0:
        return 0.0, 0.0

    total = float(array.sum())
    if total <= 0:
        return 0.0, 0.0

    sorted_values = np.sort(array)
    top_n = max(1, int(np.ceil(sorted_values.size * 0.10)))
    bottom_n = max(1, int(np.ceil(sorted_values.size * 0.50)))

    top_share = float(sorted_values[-top_n:].sum() / total)
    bottom_share = float(sorted_values[:bottom_n].sum() / total)
    return top_share, bottom_share


def compute_linear_regression(x_values: list[float] | np.ndarray, y_values: list[float] | np.ndarray) -> dict[str, float]:
    x = np.asarray(x_values, dtype=float)
    y = np.asarray(y_values, dtype=float)

    if x.size < 2 or y.size < 2:
        return {
            "slope": 0.0,
            "intercept": float(y.mean()) if y.size else 0.0,
            "correlation": 0.0,
            "r2": 0.0,
        }

    x_mean = float(np.mean(x))
    y_mean = float(np.mean(y))

    denominator = float(np.sum((x - x_mean) ** 2))
    if denominator == 0.0:
        slope = 0.0
        intercept = y_mean
        predictions = np.full_like(y, y_mean)
    else:
        slope = float(np.sum((x - x_mean) * (y - y_mean)) / denominator)
        intercept = y_mean - slope * x_mean
        predictions = slope * x + intercept

    ss_total = float(np.sum((y - y_mean) ** 2))
    ss_residual = float(np.sum((y - predictions) ** 2))
    r2 = 1.0 - (ss_residual / ss_total) if ss_total > 0 else 0.0

    if float(np.std(x)) == 0.0 or float(np.std(y)) == 0.0:
        correlation = 0.0
    else:
        correlation = float(np.corrcoef(x, y)[0, 1])
        if not np.isfinite(correlation):
            correlation = 0.0

    return {
        "slope": float(slope),
        "intercept": float(intercept),
        "correlation": float(correlation),
        "r2": float(r2),
    }


def significance_label(significance_class: str) -> str:
    if significance_class == "hotspot_95":
        return "Hotspot (95%)"
    if significance_class == "coldspot_95":
        return "Coldspot (95%)"
    return "Not Significant"


def compute_local_significance(rows: list[dict[str, Any]]) -> None:
    if len(rows) < 3:
        for row in rows:
            row["gi_star_z"] = 0.0
            row["gi_star_p"] = 1.0
            row["significance_class"] = "not_significant"
        return

    values = np.array([row["value_per_sqm"] for row in rows], dtype=float)
    coordinates = np.array([[row["centroid_lon"], row["centroid_lat"]] for row in rows], dtype=float)

    k = min(8, max(1, len(rows) - 1))

    try:
        weights = KNN.from_array(coordinates, k=k)
        local_g = G_Local(values, weights, transform="B", star=True, permutations=499, seed=42)
        z_scores = np.asarray(local_g.Zs, dtype=float)
        p_values = np.asarray(local_g.p_sim, dtype=float)
    except Exception:
        z_scores = np.zeros_like(values, dtype=float)
        p_values = np.ones_like(values, dtype=float)

    for row, z_score, p_value in zip(rows, z_scores, p_values, strict=True):
        if p_value <= 0.05 and z_score > 0:
            significance_class = "hotspot_95"
        elif p_value <= 0.05 and z_score < 0:
            significance_class = "coldspot_95"
        else:
            significance_class = "not_significant"

        row["gi_star_z"] = float(z_score)
        row["gi_star_p"] = float(p_value)
        row["significance_class"] = significance_class


def assign_cluster_names(rows: list[dict[str, Any]]) -> dict[int, str]:
    cluster_ids = sorted({int(row["cluster_id"]) for row in rows})
    if not cluster_ids:
        return {}

    stats_by_cluster: dict[int, dict[str, float]] = {}
    for cluster_id in cluster_ids:
        cluster_rows = [row for row in rows if int(row["cluster_id"]) == cluster_id]
        stats_by_cluster[cluster_id] = {
            "avg_value": float(np.mean([row["value_per_sqm"] for row in cluster_rows])),
            "avg_growth": float(np.mean([row["growth"] for row in cluster_rows])),
        }

    remaining = set(cluster_ids)
    cluster_name_map: dict[int, str] = {}

    premium_cluster = max(remaining, key=lambda cluster_id: stats_by_cluster[cluster_id]["avg_growth"])
    cluster_name_map[premium_cluster] = "Premium Growth Zones"
    remaining.remove(premium_cluster)

    if remaining:
        mature_cluster = max(remaining, key=lambda cluster_id: stats_by_cluster[cluster_id]["avg_value"])
        cluster_name_map[mature_cluster] = "Mature High-Value Zones"
        remaining.remove(mature_cluster)

    if remaining:
        stable_cluster = min(remaining, key=lambda cluster_id: stats_by_cluster[cluster_id]["avg_value"])
        cluster_name_map[stable_cluster] = "Stable Low-Value Zones"
        remaining.remove(stable_cluster)

    if remaining:
        emerging_cluster = remaining.pop()
        cluster_name_map[emerging_cluster] = "Emerging Zones"

    for cluster_id in cluster_ids:
        cluster_name_map.setdefault(cluster_id, f"Cluster {cluster_id}")

    return cluster_name_map


def save_to_sqlite(rows: list[dict[str, Any]], gini_value: float) -> None:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)

    with sqlite3.connect(DB_PATH) as connection:
        cursor = connection.cursor()
        cursor.executescript(
            """
            DROP TABLE IF EXISTS wards_metrics;
            CREATE TABLE wards_metrics (
                ward_id TEXT PRIMARY KEY,
                ward_name TEXT NOT NULL,
                area_km2 REAL NOT NULL,
                distance_km REAL NOT NULL,
                centroid_lon REAL NOT NULL,
                centroid_lat REAL NOT NULL,
                value_per_sqm REAL NOT NULL,
                growth REAL NOT NULL,
                zscore REAL NOT NULL,
                cluster_id INTEGER NOT NULL,
                cluster_name TEXT NOT NULL,
                significance_class TEXT NOT NULL,
                significance_z REAL NOT NULL,
                significance_p REAL NOT NULL,
                gini REAL NOT NULL,
                updated_at TEXT NOT NULL
            );
            """
        )

        cursor.executemany(
            """
            INSERT INTO wards_metrics (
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
                significance_class,
                significance_z,
                significance_p,
                gini,
                updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    row["ward_id"],
                    row["ward_name"],
                    row["area_km2"],
                    row["distance_km"],
                    row["centroid_lon"],
                    row["centroid_lat"],
                    row["value_per_sqm"],
                    row["growth"],
                    row["zscore"],
                    row["cluster_id"],
                    row["cluster_name"],
                    row["significance_class"],
                    row["gi_star_z"],
                    row["gi_star_p"],
                    gini_value,
                    datetime.now(timezone.utc).isoformat(),
                )
                for row in rows
            ],
        )
        cursor.execute(
            "CREATE INDEX IF NOT EXISTS idx_wards_metrics_value ON wards_metrics(value_per_sqm DESC)"
        )
        cursor.execute(
            "CREATE INDEX IF NOT EXISTS idx_wards_metrics_growth ON wards_metrics(growth DESC)"
        )
        cursor.execute(
            "CREATE INDEX IF NOT EXISTS idx_wards_metrics_cluster ON wards_metrics(cluster_id)"
        )
        cursor.execute(
            "CREATE INDEX IF NOT EXISTS idx_wards_metrics_significance ON wards_metrics(significance_class)"
        )
        connection.commit()


def build_dataset() -> dict[str, Any]:
    download_raw_geojson()

    raw_geojson = json.loads(RAW_PATH.read_text(encoding="utf-8"))
    features = raw_geojson.get("features") or []

    if not features:
        raise RuntimeError("No features found in BBMP GeoJSON input.")

    rows: list[dict[str, Any]] = []
    seen_ids: set[str] = set()

    for index, feature in enumerate(features):
        properties = feature.setdefault("properties", {})
        geometry = feature.get("geometry") or {}

        area_sq_m = geometry_area_sq_m(geometry)
        area_km2 = area_sq_m / 1_000_000.0
        centroid_lon, centroid_lat = geometry_centroid(geometry)
        distance_km = distance_to_cbd_km(centroid_lon, centroid_lat)

        raw_ward_id = pick_property(properties, WARD_ID_KEYS, f"ward_{index + 1}")
        ward_id = raw_ward_id
        if ward_id in seen_ids:
            ward_id = f"{raw_ward_id}_{index + 1}"
        seen_ids.add(ward_id)

        ward_name = pick_property(properties, WARD_NAME_KEYS, f"Ward {index + 1}")

        rows.append(
            {
                "feature": feature,
                "properties": properties,
                "ward_id": ward_id,
                "ward_name": ward_name,
                "area_sq_m": float(area_sq_m),
                "area_km2": float(area_km2),
                "centroid_lon": float(centroid_lon),
                "centroid_lat": float(centroid_lat),
                "distance_km": float(distance_km),
            }
        )

    area_values = np.array([row["area_sq_m"] for row in rows], dtype=float)
    median_area_sq_m = float(np.median(area_values))

    # Area-based value proxy: smaller wards and centrally located wards get higher proxy value.
    base_guidance_value = 55_000.0
    for row in rows:
        area_factor = (median_area_sq_m / max(row["area_sq_m"], 1.0)) ** 0.45
        distance_factor = 1.0 / (1.0 + 0.06 * row["distance_km"])
        value_per_sqm = float(np.clip(base_guidance_value * area_factor * distance_factor, 12_000.0, 160_000.0))
        row["value_per_sqm"] = value_per_sqm

    values = np.array([row["value_per_sqm"] for row in rows], dtype=float)
    median_value = float(np.median(values))
    mean_value = float(np.mean(values))
    std_value = float(np.std(values))
    if std_value == 0:
        std_value = 1.0

    for row in rows:
        growth = (row["value_per_sqm"] - median_value) / median_value if median_value else 0.0
        zscore = (row["value_per_sqm"] - mean_value) / std_value
        row["growth"] = float(growth)
        row["zscore"] = float(zscore)

    compute_local_significance(rows)

    matrix = np.column_stack(
        [
            np.log(values),
            np.array([row["growth"] for row in rows], dtype=float),
            np.array([row["zscore"] for row in rows], dtype=float),
            np.array([row["area_km2"] for row in rows], dtype=float),
            np.array([row["distance_km"] for row in rows], dtype=float),
            np.array([row["gi_star_z"] for row in rows], dtype=float),
        ]
    )
    scaled_matrix = StandardScaler().fit_transform(matrix)
    cluster_ids = KMeans(n_clusters=CLUSTER_COUNT, n_init=25, random_state=42).fit_predict(scaled_matrix)

    for row, cluster_id in zip(rows, cluster_ids, strict=True):
        row["cluster_id"] = int(cluster_id)

    cluster_name_map = assign_cluster_names(rows)
    for row in rows:
        row["cluster_name"] = cluster_name_map.get(int(row["cluster_id"]), f"Cluster {row['cluster_id']}")

    for row in rows:
        row_properties = row["properties"]
        row_properties["wardId"] = row["ward_id"]
        row_properties["wardName"] = row["ward_name"]
        row_properties["areaKm2"] = round(row["area_km2"], 6)
        row_properties["distanceToCenterKm"] = round(row["distance_km"], 3)
        row_properties["distance_km"] = round(row["distance_km"], 3)
        row_properties["centroid_lon"] = round(row["centroid_lon"], 6)
        row_properties["centroid_lat"] = round(row["centroid_lat"], 6)
        row_properties["valuePerSqm"] = round(row["value_per_sqm"], 2)
        row_properties["growth"] = round(row["growth"], 6)
        row_properties["zscore"] = round(row["zscore"], 6)
        row_properties["cluster_id"] = int(row["cluster_id"])
        row_properties["cluster_name"] = row["cluster_name"]
        row_properties["gi_star_z"] = round(row["gi_star_z"], 6)
        row_properties["gi_star_p"] = round(row["gi_star_p"], 6)
        row_properties["significance_class"] = row["significance_class"]
        row_properties["significance_label"] = significance_label(row["significance_class"])

    gini_value = gini_coefficient(values.tolist())
    top_share, bottom_share = inequality_shares(values)
    regression = compute_linear_regression(
        [row["distance_km"] for row in rows],
        [row["value_per_sqm"] for row in rows],
    )

    PROCESSED_PATH.parent.mkdir(parents=True, exist_ok=True)
    PROCESSED_PATH.write_text(json.dumps(raw_geojson, separators=(",", ":")), encoding="utf-8")

    save_to_sqlite(rows, gini_value)

    total_hotspots = sum(1 for row in rows if row["significance_class"] == "hotspot_95")
    total_coldspots = sum(1 for row in rows if row["significance_class"] == "coldspot_95")

    return {
        "feature_count": len(rows),
        "gini": round(gini_value, 6),
        "value_min": round(float(values.min()), 2),
        "value_median": round(median_value, 2),
        "value_max": round(float(values.max()), 2),
        "total_hotspots": total_hotspots,
        "total_coldspots": total_coldspots,
        "top_10_percent_share": round(top_share, 6),
        "bottom_50_percent_share": round(bottom_share, 6),
        "regression": {
            "slope": round(regression["slope"], 6),
            "intercept": round(regression["intercept"], 6),
            "correlation": round(regression["correlation"], 6),
            "r2": round(regression["r2"], 6),
        },
    }


if __name__ == "__main__":
    summary = build_dataset()
    print(json.dumps(summary, indent=2))