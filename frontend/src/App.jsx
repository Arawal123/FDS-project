import { useCallback, useEffect, useMemo, useState } from 'react';
import DeckGL from '@deck.gl/react';
import { GeoJsonLayer } from '@deck.gl/layers';
import { AmbientLight, FlyToInterpolator, LightingEffect, PointLight } from '@deck.gl/core';
import MapLibreMap from 'react-map-gl/maplibre';
import 'maplibre-gl/dist/maplibre-gl.css';
import './App.css';

const MAP_STYLE = 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json';

const INITIAL_VIEW_STATE = {
  longitude: 77.5946,
  latitude: 12.9716,
  zoom: 10.8,
  pitch: 45,
  bearing: 0,
  minZoom: 9,
  maxZoom: 16
};

const ambientLight = new AmbientLight({
  color: [255, 255, 255],
  intensity: 0.85
});

const keyLight = new PointLight({
  color: [255, 255, 255],
  intensity: 1.2,
  position: [77.65, 12.99, 8000]
});

const rimLight = new PointLight({
  color: [214, 228, 255],
  intensity: 0.9,
  position: [77.5, 12.9, 5000]
});

const lightingEffect = new LightingEffect({ ambientLight, keyLight, rimLight });

const material = {
  ambient: 0.32,
  diffuse: 0.63,
  shininess: 48,
  specularColor: [90, 98, 108]
};

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function interpolateChannel(start, end, t) {
  return Math.round(start + (end - start) * t);
}

function interpolateColor(colorA, colorB, t) {
  return [
    interpolateChannel(colorA[0], colorB[0], t),
    interpolateChannel(colorA[1], colorB[1], t),
    interpolateChannel(colorA[2], colorB[2], t)
  ];
}

function growthToColor(growth) {
  const normalizedGrowth = Number.isFinite(growth) ? growth : 0;
  const clampedGrowth = clamp(normalizedGrowth, -0.6, 0.6);

  if (clampedGrowth <= 0) {
    const t = (clampedGrowth + 0.6) / 0.6;
    return interpolateColor([39, 101, 191], [244, 244, 236], t);
  }

  const t = clampedGrowth / 0.6;
  return interpolateColor([244, 244, 236], [194, 39, 49], t);
}

function formatNumber(value, digits = 2) {
  return Number(value ?? 0).toLocaleString('en-IN', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits
  });
}

function formatGrowth(value) {
  return `${(Number(value ?? 0) * 100).toFixed(2)}%`;
}

function getWardId(feature) {
  return String(feature?.properties?.wardId ?? feature?.properties?.ward_id ?? '');
}

function significanceLabel(significanceClass) {
  if (significanceClass === 'hotspot_95') {
    return 'Hotspot (95%)';
  }

  if (significanceClass === 'coldspot_95') {
    return 'Coldspot (95%)';
  }

  return 'Not Significant';
}

function regressionInterpretation(regression) {
  if (!regression) {
    return 'Regression metrics are loading.';
  }

  const slope = Number(regression.slope) || 0;
  const r2 = Number(regression.r2) || 0;
  const correlation = Number(regression.correlation) || 0;

  const slopeDirection = slope < 0
    ? 'Value per sqm decreases as distance from CBD increases.'
    : 'Value per sqm increases as distance from CBD increases.';

  let strength = 'weak';
  if (Math.abs(correlation) >= 0.6) {
    strength = 'strong';
  } else if (Math.abs(correlation) >= 0.35) {
    strength = 'moderate';
  }

  return `${slopeDirection} Relationship strength is ${strength} (R² ${r2.toFixed(3)}).`;
}

function modeFillColor(properties, displayMode) {
  if (displayMode === 'significance') {
    if (properties.significance_class === 'hotspot_95') {
      return [238, 44, 44, 238];
    }
    if (properties.significance_class === 'coldspot_95') {
      return [36, 98, 236, 238];
    }
    return [156, 163, 172, 55];
  }

  const rgb = growthToColor(Number(properties.growth));
  return [rgb[0], rgb[1], rgb[2], 220];
}

function modeLineColor(properties, displayMode) {
  if (displayMode === 'significance') {
    if (properties.significance_class === 'hotspot_95' || properties.significance_class === 'coldspot_95') {
      return [0, 0, 0, 240];
    }
    return [92, 104, 118, 80];
  }

  return [32, 44, 56, 170];
}

function modeLineWidth(properties, displayMode) {
  if (displayMode === 'significance') {
    return properties.significance_class === 'hotspot_95' || properties.significance_class === 'coldspot_95' ? 2 : 1;
  }
  return 1;
}

function CollapsibleSection({ title, defaultOpen = true, children }) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <section className="section-block">
      <button
        type="button"
        className="section-header"
        onClick={() => setOpen((previous) => !previous)}
      >
        <span>{title}</span>
        <span className="section-toggle">{open ? '-' : '+'}</span>
      </button>
      {open ? <div className="section-body">{children}</div> : null}
    </section>
  );
}

function WardRankList({ title, wards, onWardSelect, metricFormatter }) {
  return (
    <div className="rank-list">
      <h4>{title}</h4>
      <ul>
        {wards.slice(0, 10).map((ward, index) => (
          <li key={`${title}-${ward.ward_id}`}>
            <button type="button" onClick={() => onWardSelect(ward)}>
              <span>{index + 1}. {ward.ward_name}</span>
              <span className="rank-value">{metricFormatter(ward)}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ScatterPlot({ points, regression }) {
  const width = 285;
  const height = 178;
  const margin = 28;

  if (!points.length) {
    return <div className="placeholder">Scatter data unavailable.</div>;
  }

  const xValues = points.map((point) => point.x);
  const yValues = points.map((point) => point.y);

  const xMin = Math.min(...xValues);
  const xMax = Math.max(...xValues);
  const yMin = Math.min(...yValues);
  const yMax = Math.max(...yValues);

  const safeXMax = xMax === xMin ? xMin + 1 : xMax;
  const safeYMax = yMax === yMin ? yMin + 1 : yMax;

  const scaleX = (value) => margin + ((value - xMin) / (safeXMax - xMin)) * (width - margin * 2);
  const scaleY = (value) => height - margin - ((value - yMin) / (safeYMax - yMin)) * (height - margin * 2);

  const slope = Number(regression?.slope) || 0;
  const intercept = Number(regression?.intercept) || 0;
  const lineY1 = slope * xMin + intercept;
  const lineY2 = slope * safeXMax + intercept;

  return (
    <svg className="scatter-plot" viewBox={`0 0 ${width} ${height}`} aria-label="Distance decay scatter plot">
      <line x1={margin} y1={height - margin} x2={width - margin} y2={height - margin} className="axis-line" />
      <line x1={margin} y1={margin} x2={margin} y2={height - margin} className="axis-line" />

      {points.map((point, index) => (
        <circle
          key={`point-${index}`}
          cx={scaleX(point.x)}
          cy={scaleY(point.y)}
          r="2"
          className="scatter-point"
        />
      ))}

      <line
        x1={scaleX(xMin)}
        y1={scaleY(lineY1)}
        x2={scaleX(safeXMax)}
        y2={scaleY(lineY2)}
        className="regression-line"
      />

      <text x={width / 2} y={height - 6} textAnchor="middle" className="axis-label">distance_km</text>
      <text x={-height / 2} y={12} transform="rotate(-90)" textAnchor="middle" className="axis-label">valuePerSqm</text>
    </svg>
  );
}

export default function App() {
  const [geojson, setGeojson] = useState(null);
  const [insights, setInsights] = useState(null);
  const [error, setError] = useState('');
  const [viewState, setViewState] = useState(INITIAL_VIEW_STATE);
  const [displayMode, setDisplayMode] = useState('raw');
  const [activeCluster, setActiveCluster] = useState('all');
  const [selectedWardId, setSelectedWardId] = useState('');
  const [pinnedWard, setPinnedWard] = useState(null);

  useEffect(() => {
    let cancelled = false;

    async function loadData() {
      try {
        const [geojsonResponse, insightsResponse] = await Promise.all([
          fetch('/api/geojson'),
          fetch('/api/insights')
        ]);

        if (!geojsonResponse.ok) {
          throw new Error(`GeoJSON request failed: ${geojsonResponse.status}`);
        }

        if (!insightsResponse.ok) {
          throw new Error(`Insights request failed: ${insightsResponse.status}`);
        }

        const [geojsonPayload, insightsPayload] = await Promise.all([
          geojsonResponse.json(),
          insightsResponse.json()
        ]);

        if (!cancelled) {
          setGeojson(geojsonPayload);
          setInsights(insightsPayload);
        }
      } catch (caughtError) {
        if (!cancelled) {
          setError(caughtError instanceof Error ? caughtError.message : 'Failed to load data.');
        }
      }
    }

    loadData();

    return () => {
      cancelled = true;
    };
  }, []);

  const features = geojson?.features ?? [];

  const featuresByWardId = useMemo(() => {
    const byId = new Map();
    for (const feature of features) {
      byId.set(getWardId(feature), feature);
    }
    return byId;
  }, [features]);

  const visibleFeatures = useMemo(() => {
    if (activeCluster === 'all') {
      return features;
    }

    return features.filter(
      (feature) => String(feature.properties?.cluster_id ?? '') === String(activeCluster)
    );
  }, [features, activeCluster]);

  const visibleFeatureCollection = useMemo(
    () => ({ type: 'FeatureCollection', features: visibleFeatures }),
    [visibleFeatures]
  );

  const selectedFeature = useMemo(() => {
    if (!selectedWardId) {
      return null;
    }

    return featuresByWardId.get(String(selectedWardId)) ?? null;
  }, [featuresByWardId, selectedWardId]);

  const selectedFeatureCollection = useMemo(() => {
    if (!selectedFeature) {
      return null;
    }

    return {
      type: 'FeatureCollection',
      features: [selectedFeature]
    };
  }, [selectedFeature]);

  const pinFromFeature = useCallback((feature, shouldFly = true) => {
    if (!feature) {
      return;
    }

    const properties = feature.properties || {};
    const wardId = String(properties.wardId ?? properties.ward_id ?? '');

    if (!wardId) {
      return;
    }

    setSelectedWardId(wardId);
    setPinnedWard({
      ward_id: wardId,
      ward_name: properties.wardName || properties.KGISWardName || 'Unknown ward',
      value_per_sqm: Number(properties.valuePerSqm) || 0,
      growth: Number(properties.growth) || 0,
      zscore: Number(properties.zscore) || 0,
      cluster_id: properties.cluster_id,
      cluster_name: properties.cluster_name,
      significance_class: properties.significance_class,
      distance_km: Number(properties.distance_km ?? properties.distanceToCenterKm) || 0
    });

    if (!shouldFly) {
      return;
    }

    const lon = Number(properties.centroid_lon);
    const lat = Number(properties.centroid_lat);

    if (Number.isFinite(lon) && Number.isFinite(lat)) {
      setViewState((previous) => ({
        ...previous,
        longitude: lon,
        latitude: lat,
        zoom: Math.max(previous.zoom, 12.5),
        pitch: 45,
        transitionInterpolator: new FlyToInterpolator({ speed: 1.5 }),
        transitionDuration: 1000
      }));
    }
  }, []);

  const onWardSelect = useCallback((ward) => {
    setActiveCluster('all');
    const feature = featuresByWardId.get(String(ward.ward_id ?? ''));

    if (feature) {
      pinFromFeature(feature, true);
      return;
    }

    const lon = Number(ward.centroid_lon);
    const lat = Number(ward.centroid_lat);

    setSelectedWardId(String(ward.ward_id ?? ''));
    setPinnedWard({
      ward_id: String(ward.ward_id ?? ''),
      ward_name: ward.ward_name,
      value_per_sqm: Number(ward.value_per_sqm) || 0,
      growth: Number(ward.growth) || 0,
      zscore: Number(ward.zscore) || 0,
      cluster_id: ward.cluster_id,
      cluster_name: ward.cluster_name,
      significance_class: ward.significance_class,
      distance_km: Number(ward.distance_km) || 0
    });

    if (Number.isFinite(lon) && Number.isFinite(lat)) {
      setViewState((previous) => ({
        ...previous,
        longitude: lon,
        latitude: lat,
        zoom: Math.max(previous.zoom, 12.5),
        pitch: 45,
        transitionInterpolator: new FlyToInterpolator({ speed: 1.5 }),
        transitionDuration: 1000
      }));
    }
  }, [featuresByWardId, pinFromFeature]);

  const layers = useMemo(() => {
    if (!geojson) {
      return [];
    }

    const baseLayer = new GeoJsonLayer({
      id: 'bbmp-wards-layer',
      data: visibleFeatureCollection,
      filled: true,
      extruded: true,
      wireframe: true,
      stroked: true,
      opacity: 0.8,
      lineWidthUnits: 'pixels',
      lineWidthMinPixels: 1,
      getLineWidth: (feature) => modeLineWidth(feature.properties || {}, displayMode),
      getLineColor: (feature) => modeLineColor(feature.properties || {}, displayMode),
      getFillColor: (feature) => modeFillColor(feature.properties || {}, displayMode),
      getElevation: (feature) => {
        const valuePerSqm = Number(feature.properties?.valuePerSqm) || 0;
        return Math.sqrt(Math.max(valuePerSqm, 0)) * 10;
      },
      material,
      pickable: true,
      autoHighlight: true,
      highlightColor: [255, 255, 255, 130],
      onClick: (info) => {
        if (info.object) {
          pinFromFeature(info.object, false);
        }
      }
    });

    if (!selectedFeatureCollection) {
      return [baseLayer];
    }

    const selectedOutlineLayer = new GeoJsonLayer({
      id: 'selected-ward-outline',
      data: selectedFeatureCollection,
      filled: false,
      stroked: true,
      extruded: false,
      lineWidthUnits: 'pixels',
      lineWidthMinPixels: 4,
      getLineWidth: 4,
      getLineColor: [249, 198, 73, 255],
      pickable: false
    });

    return [baseLayer, selectedOutlineLayer];
  }, [displayMode, geojson, pinFromFeature, selectedFeatureCollection, visibleFeatureCollection]);

  const tooltip = ({ object }) => {
    if (!object) {
      return null;
    }

    const properties = object.properties || {};
    const wardName = String(properties.wardName || properties.KGISWardName || 'Unknown ward');

    return {
      html: [
        `<div class="tooltip-title">${wardName}</div>`,
        `<div>valuePerSqm: <strong>${formatNumber(properties.valuePerSqm)}</strong></div>`,
        `<div>growth: <strong>${formatGrowth(properties.growth)}</strong></div>`,
        `<div>zscore: <strong>${formatNumber(properties.zscore, 3)}</strong></div>`,
        `<div>cluster_id: <strong>${properties.cluster_id ?? '-'}</strong></div>`,
        `<div>Significance: <strong>${significanceLabel(properties.significance_class)}</strong></div>`
      ].join(''),
      style: {
        backgroundColor: 'rgba(16, 21, 31, 0.94)',
        color: '#e8edf2',
        border: '1px solid rgba(255, 255, 255, 0.24)',
        borderRadius: '10px',
        padding: '10px 12px',
        fontFamily: 'Space Grotesk, sans-serif'
      }
    };
  };

  const legendGradient = useMemo(
    () =>
      `linear-gradient(90deg,
      rgb(${growthToColor(-0.6).join(',')}),
      rgb(${growthToColor(-0.3).join(',')}),
      rgb(${growthToColor(0).join(',')}),
      rgb(${growthToColor(0.3).join(',')}),
      rgb(${growthToColor(0.6).join(',')}))`,
    []
  );

  const top10Value = insights?.top_10_value ?? insights?.top_10_by_value ?? [];
  const bottom10Value = insights?.bottom_10_value ?? [];
  const top10Growth = insights?.top_10_growth ?? insights?.top_10_by_growth ?? [];
  const bottom10Growth = insights?.bottom_10_growth ?? [];

  const clusterSummary = insights?.cluster_summary ?? [];
  const maxClusterValue = Math.max(1, ...clusterSummary.map((cluster) => Number(cluster.avg_value) || 0));

  const scatterPoints = useMemo(
    () =>
      features
        .map((feature) => ({
          x: Number(feature.properties?.distance_km ?? feature.properties?.distanceToCenterKm),
          y: Number(feature.properties?.valuePerSqm)
        }))
        .filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y)),
    [features]
  );

  return (
    <div className="app-shell">
      <DeckGL
        viewState={viewState}
        onViewStateChange={({ viewState: nextViewState }) => setViewState(nextViewState)}
        controller={{
          dragRotate: true,
          touchRotate: true,
          inertia: true
        }}
        effects={[lightingEffect]}
        layers={layers}
        getTooltip={tooltip}
      >
        <MapLibreMap mapStyle={MAP_STYLE} reuseMaps dragRotate touchPitch />
      </DeckGL>

      <div className="panel panel-title">
        <h1>Bengaluru Wards 3D Analytics</h1>
        <p>Hold down shift to rotate</p>
      </div>

      <aside className="panel panel-right">
        <CollapsibleSection title="SPATIAL SIGNIFICANCE" defaultOpen>
          <div className="mode-toggle">
            <button
              type="button"
              className={displayMode === 'raw' ? 'active' : ''}
              onClick={() => setDisplayMode('raw')}
            >
              Raw Mode
            </button>
            <button
              type="button"
              className={displayMode === 'significance' ? 'active' : ''}
              onClick={() => setDisplayMode('significance')}
            >
              Significance Mode
            </button>
          </div>

          <div className="stat-row">
            <span>Hotspots (95%)</span>
            <strong>{insights?.total_hotspots ?? 0}</strong>
          </div>
          <div className="stat-row">
            <span>Coldspots (95%)</span>
            <strong>{insights?.total_coldspots ?? 0}</strong>
          </div>

          <div className="mode-legend">
            <span className="legend-chip hotspot">Hotspot</span>
            <span className="legend-chip coldspot">Coldspot</span>
            <span className="legend-chip neutral">Not Significant</span>
          </div>
        </CollapsibleSection>

        <CollapsibleSection title="TOP & BOTTOM WARDS" defaultOpen>
          <div className="rank-grid">
            <WardRankList
              title="Top 10 by Value"
              wards={top10Value}
              onWardSelect={onWardSelect}
              metricFormatter={(ward) => formatNumber(ward.value_per_sqm)}
            />
            <WardRankList
              title="Bottom 10 by Value"
              wards={bottom10Value}
              onWardSelect={onWardSelect}
              metricFormatter={(ward) => formatNumber(ward.value_per_sqm)}
            />
            <WardRankList
              title="Top 10 by Growth"
              wards={top10Growth}
              onWardSelect={onWardSelect}
              metricFormatter={(ward) => formatGrowth(ward.growth)}
            />
            <WardRankList
              title="Bottom 10 by Growth"
              wards={bottom10Growth}
              onWardSelect={onWardSelect}
              metricFormatter={(ward) => formatGrowth(ward.growth)}
            />
          </div>
        </CollapsibleSection>

        <CollapsibleSection title="DISTANCE DECAY MODEL" defaultOpen>
          <ScatterPlot points={scatterPoints} regression={insights?.regression} />
          <div className="regression-grid">
            <div>
              <span>Correlation</span>
              <strong>{formatNumber(insights?.regression?.correlation, 3)}</strong>
            </div>
            <div>
              <span>R²</span>
              <strong>{formatNumber(insights?.regression?.r2, 3)}</strong>
            </div>
            <div>
              <span>Slope</span>
              <strong>{formatNumber(insights?.regression?.slope, 2)}</strong>
            </div>
          </div>
          <p className="interpretation">{regressionInterpretation(insights?.regression)}</p>
        </CollapsibleSection>

        <CollapsibleSection title="CLUSTER TYPES" defaultOpen>
          <div className="cluster-filters">
            <button
              type="button"
              className={activeCluster === 'all' ? 'active' : ''}
              onClick={() => setActiveCluster('all')}
            >
              All Clusters
            </button>
            {clusterSummary.map((cluster) => (
              <button
                type="button"
                key={`cluster-filter-${cluster.cluster_id}`}
                className={String(activeCluster) === String(cluster.cluster_id) ? 'active' : ''}
                onClick={() => setActiveCluster(String(cluster.cluster_id))}
              >
                {cluster.cluster_name}
              </button>
            ))}
          </div>

          <div className="cluster-bars">
            {clusterSummary.map((cluster) => {
              const width = ((Number(cluster.avg_value) || 0) / maxClusterValue) * 100;
              return (
                <div className="cluster-bar-row" key={`cluster-summary-${cluster.cluster_id}`}>
                  <div className="cluster-bar-meta">
                    <span>{cluster.cluster_name}</span>
                    <span>{formatNumber(cluster.avg_value, 0)}</span>
                  </div>
                  <div className="bar-track">
                    <div className="bar-fill" style={{ width: `${width}%` }} />
                  </div>
                  <small>
                    {cluster.ward_count} wards | avg growth {formatGrowth(cluster.avg_growth)}
                  </small>
                </div>
              );
            })}
          </div>
        </CollapsibleSection>

        <CollapsibleSection title="INEQUALITY ANALYSIS" defaultOpen>
          <div className="inequality-grid">
            <div>
              <span>Gini</span>
              <strong>{formatNumber(insights?.gini, 3)}</strong>
            </div>
            <div>
              <span>Top 10% Share</span>
              <strong>{formatGrowth(insights?.top_10_percent_share)}</strong>
            </div>
            <div>
              <span>Bottom 50% Share</span>
              <strong>{formatGrowth(insights?.bottom_50_percent_share)}</strong>
            </div>
          </div>

          <div className="share-bars">
            <div className="share-row-bar">
              <span>Top 10%</span>
              <div className="bar-track">
                <div
                  className="bar-fill bar-fill-hot"
                  style={{ width: `${(Number(insights?.top_10_percent_share) || 0) * 100}%` }}
                />
              </div>
            </div>
            <div className="share-row-bar">
              <span>Bottom 50%</span>
              <div className="bar-track">
                <div
                  className="bar-fill bar-fill-cool"
                  style={{ width: `${(Number(insights?.bottom_50_percent_share) || 0) * 100}%` }}
                />
              </div>
            </div>
          </div>
        </CollapsibleSection>
      </aside>

      {displayMode === 'raw' ? (
        <aside className="panel panel-legend">
          <h2>Growth Legend</h2>
          <div className="legend-ramp" style={{ background: legendGradient }} />
          <div className="legend-labels">
            <span>-60%</span>
            <span>-30%</span>
            <span>0%</span>
            <span>+30%</span>
            <span>+60%</span>
          </div>
        </aside>
      ) : null}

      {pinnedWard ? (
        <div className="panel panel-pinned">
          <div className="tooltip-title">{pinnedWard.ward_name}</div>
          <div>valuePerSqm: <strong>{formatNumber(pinnedWard.value_per_sqm)}</strong></div>
          <div>growth: <strong>{formatGrowth(pinnedWard.growth)}</strong></div>
          <div>zscore: <strong>{formatNumber(pinnedWard.zscore, 3)}</strong></div>
          <div>cluster: <strong>{pinnedWard.cluster_name || pinnedWard.cluster_id}</strong></div>
          <div>Significance: <strong>{significanceLabel(pinnedWard.significance_class)}</strong></div>
        </div>
      ) : null}

      {!geojson && !error ? <div className="panel panel-loading">Loading wards and insights...</div> : null}
      {error ? <div className="panel panel-error">{error}</div> : null}
    </div>
  );
}
