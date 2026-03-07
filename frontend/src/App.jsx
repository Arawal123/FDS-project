import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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

const HOVER_INTENT_DELAY_MS = 100;
const HOVER_TOOLTIP_HIDE_MS = 140;
const HOVER_GLOW_RAMP_MS = 180;
const CINEMATIC_PRIMARY_MS = 1080;
const CINEMATIC_SETTLE_MS = 680;
const ELEVATION_PULSE_MS = 700;
const LIGHT_DRIFT_INTERVAL_MS = 90;
const NARROW_SCREEN_BREAKPOINT = 760;

const ambientLight = new AmbientLight({
  color: [255, 255, 255],
  intensity: 0.85
});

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

function cubicEaseOut(value) {
  return 1 - (1 - value) ** 3;
}

function stripTransitionProps(state) {
  const { transitionInterpolator, transitionDuration, transitionEasing, ...rest } = state || {};
  return rest;
}

function usePrefersReducedMotion() {
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return undefined;
    }

    const mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    const syncPreference = () => setPrefersReducedMotion(Boolean(mediaQuery.matches));

    syncPreference();

    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', syncPreference);
      return () => mediaQuery.removeEventListener('change', syncPreference);
    }

    mediaQuery.addListener(syncPreference);
    return () => mediaQuery.removeListener(syncPreference);
  }, []);

  return prefersReducedMotion;
}

function useIsNarrowScreen(breakpointPx) {
  const [isNarrowScreen, setIsNarrowScreen] = useState(() => {
    if (typeof window === 'undefined') {
      return false;
    }
    return window.innerWidth <= breakpointPx;
  });

  useEffect(() => {
    if (typeof window === 'undefined') {
      return undefined;
    }

    const handleResize = () => {
      setIsNarrowScreen(window.innerWidth <= breakpointPx);
    };

    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [breakpointPx]);

  return isNarrowScreen;
}

function getTooltipPosition(x, y) {
  const offset = 14;

  if (typeof window === 'undefined') {
    return { left: x + offset, top: y + offset };
  }

  const estimatedWidth = 250;
  const estimatedHeight = 170;
  const viewportPadding = 14;

  return {
    left: clamp(x + offset, viewportPadding, window.innerWidth - estimatedWidth - viewportPadding),
    top: clamp(y + offset, viewportPadding, window.innerHeight - estimatedHeight - viewportPadding)
  };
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
  const shellRef = useRef(null);
  const hoverIntentTimeoutRef = useRef(null);
  const hoverTooltipHideTimeoutRef = useRef(null);
  const hoverPendingRef = useRef(null);
  const hoverCandidateWardIdRef = useRef('');
  const hoverGlowFrameRef = useRef(null);
  const cinematicTimersRef = useRef([]);
  const cinematicSequenceRef = useRef(0);
  const cinematicActiveRef = useRef(false);
  const elevationPulseFrameRef = useRef(null);
  const parallaxFrameRef = useRef(null);
  const parallaxPointerRef = useRef({ x: 0, y: 0 });

  const [geojson, setGeojson] = useState(null);
  const [insights, setInsights] = useState(null);
  const [error, setError] = useState('');
  const [viewState, setViewState] = useState(INITIAL_VIEW_STATE);
  const [displayMode, setDisplayMode] = useState('raw');
  const [activeCluster, setActiveCluster] = useState('all');
  const [selectedWardId, setSelectedWardId] = useState('');
  const [pinnedWard, setPinnedWard] = useState(null);
  const [hoveredWardId, setHoveredWardId] = useState('');
  const [hoverGlow, setHoverGlow] = useState({ wardId: '', intensity: 0 });
  const [hoverTooltip, setHoverTooltip] = useState({
    feature: null,
    x: 0,
    y: 0,
    visible: false
  });
  const [elevationPulse, setElevationPulse] = useState({ wardId: '', intensity: 0 });
  const [lightDriftPhase, setLightDriftPhase] = useState(0);

  const prefersReducedMotion = usePrefersReducedMotion();
  const isNarrowScreen = useIsNarrowScreen(NARROW_SCREEN_BREAKPOINT);
  const motionEnabled = !prefersReducedMotion;
  const ambientEffectsEnabled = motionEnabled && !isNarrowScreen;

  useEffect(() => {
    let cancelled = false;
    let retryHandle = null;

    async function loadData(attempt = 0) {
      try {
        const [geojsonResponse, insightsResponse] = await Promise.all([
          fetch('/api/geojson', { cache: 'no-store' }),
          fetch('/api/insights', { cache: 'no-store' })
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
          setError('');
        }
      } catch (caughtError) {
        if (!cancelled) {
          const message = caughtError instanceof Error ? caughtError.message : 'Failed to load data.';
          const delayMs = Math.min(1000 * 2 ** attempt, 8000);
          setError(`${message}. Retrying in ${Math.round(delayMs / 1000)}s...`);
          retryHandle = setTimeout(() => loadData(attempt + 1), delayMs);
        }
      }
    }

    loadData();

    return () => {
      cancelled = true;
      if (retryHandle) {
        clearTimeout(retryHandle);
      }
    };
  }, []);

  useEffect(() => {
    if (!ambientEffectsEnabled) {
      setLightDriftPhase(0);
      return undefined;
    }

    const intervalHandle = setInterval(() => {
      setLightDriftPhase((previous) => previous + 0.08);
    }, LIGHT_DRIFT_INTERVAL_MS);

    return () => clearInterval(intervalHandle);
  }, [ambientEffectsEnabled]);

  const clearHoverIntentTimer = useCallback(() => {
    if (hoverIntentTimeoutRef.current) {
      clearTimeout(hoverIntentTimeoutRef.current);
      hoverIntentTimeoutRef.current = null;
    }
  }, []);

  const clearHoverTooltipHideTimer = useCallback(() => {
    if (hoverTooltipHideTimeoutRef.current) {
      clearTimeout(hoverTooltipHideTimeoutRef.current);
      hoverTooltipHideTimeoutRef.current = null;
    }
  }, []);

  const clearCinematicTimers = useCallback(() => {
    for (const timerHandle of cinematicTimersRef.current) {
      clearTimeout(timerHandle);
    }
    cinematicTimersRef.current = [];
  }, []);

  useEffect(() => () => {
    clearHoverIntentTimer();
    clearHoverTooltipHideTimer();
    clearCinematicTimers();
    if (hoverGlowFrameRef.current) {
      cancelAnimationFrame(hoverGlowFrameRef.current);
    }
    if (elevationPulseFrameRef.current) {
      cancelAnimationFrame(elevationPulseFrameRef.current);
    }
    if (parallaxFrameRef.current) {
      cancelAnimationFrame(parallaxFrameRef.current);
    }
  }, [clearCinematicTimers, clearHoverIntentTimer, clearHoverTooltipHideTimer]);

  const lightingEffect = useMemo(() => {
    const phase = ambientEffectsEnabled ? lightDriftPhase : 0;
    const driftX = Math.sin(phase) * 0.03;
    const driftY = Math.cos(phase * 0.83) * 0.023;

    const keyLight = new PointLight({
      color: [255, 255, 255],
      intensity: 1.2,
      position: [77.65 + driftX, 12.99 + driftY, 8000]
    });

    const rimLight = new PointLight({
      color: [214, 228, 255],
      intensity: 0.9,
      position: [77.5 - driftX * 0.74, 12.9 - driftY * 0.62, 5000]
    });

    return new LightingEffect({ ambientLight, keyLight, rimLight });
  }, [ambientEffectsEnabled, lightDriftPhase]);

  const animateHoverGlow = useCallback((wardId) => {
    if (hoverGlowFrameRef.current) {
      cancelAnimationFrame(hoverGlowFrameRef.current);
      hoverGlowFrameRef.current = null;
    }

    if (!wardId) {
      setHoverGlow({ wardId: '', intensity: 0 });
      return;
    }

    if (!motionEnabled) {
      setHoverGlow({ wardId, intensity: 1 });
      return;
    }

    setHoverGlow({ wardId, intensity: 0 });
    const startedAt = performance.now();

    const frame = (timestamp) => {
      const elapsed = timestamp - startedAt;
      const progress = clamp(elapsed / HOVER_GLOW_RAMP_MS, 0, 1);
      const intensity = cubicEaseOut(progress);

      setHoverGlow({ wardId, intensity });

      if (progress < 1) {
        hoverGlowFrameRef.current = requestAnimationFrame(frame);
      } else {
        hoverGlowFrameRef.current = null;
      }
    };

    hoverGlowFrameRef.current = requestAnimationFrame(frame);
  }, [motionEnabled]);

  const hideHoverTooltip = useCallback(() => {
    clearHoverTooltipHideTimer();
    setHoverTooltip((previous) => (
      previous.feature ? { ...previous, visible: false } : previous
    ));

    hoverTooltipHideTimeoutRef.current = setTimeout(() => {
      setHoverTooltip((previous) => ({
        ...previous,
        feature: null,
        visible: false
      }));
      hoverTooltipHideTimeoutRef.current = null;
    }, HOVER_TOOLTIP_HIDE_MS);
  }, [clearHoverTooltipHideTimer]);

  const showHoverTooltip = useCallback((feature, x, y) => {
    clearHoverTooltipHideTimer();
    setHoverTooltip({
      feature,
      x,
      y,
      visible: true
    });
  }, [clearHoverTooltipHideTimer]);

  const cancelCinematicSequence = useCallback(() => {
    cinematicSequenceRef.current += 1;
    cinematicActiveRef.current = false;
    clearCinematicTimers();
  }, [clearCinematicTimers]);

  const startCinematicFocus = useCallback((lon, lat) => {
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) {
      return;
    }

    if (!motionEnabled) {
      cancelCinematicSequence();
      setViewState((previous) => ({
        ...stripTransitionProps(previous),
        longitude: lon,
        latitude: lat,
        zoom: Math.max(previous.zoom, 12.5),
        pitch: 45,
        bearing: 0
      }));
      return;
    }

    cancelCinematicSequence();
    const sequenceId = cinematicSequenceRef.current;
    cinematicActiveRef.current = true;

    setViewState((previous) => {
      const bearingDirection = lon >= previous.longitude ? 1 : -1;

      return {
        ...stripTransitionProps(previous),
        longitude: lon,
        latitude: lat,
        zoom: Math.max(previous.zoom, 12.5),
        pitch: 45,
        bearing: bearingDirection * 8,
        transitionInterpolator: new FlyToInterpolator({ speed: 1.5, curve: 1.3 }),
        transitionDuration: CINEMATIC_PRIMARY_MS,
        transitionEasing: cubicEaseOut
      };
    });

    const settleTimeout = setTimeout(() => {
      if (cinematicSequenceRef.current !== sequenceId) {
        return;
      }

      setViewState((previous) => ({
        ...stripTransitionProps(previous),
        longitude: lon,
        latitude: lat,
        zoom: Math.max(previous.zoom, 12.5),
        pitch: 45,
        bearing: 0,
        transitionInterpolator: new FlyToInterpolator({ speed: 1.2, curve: 1.1 }),
        transitionDuration: CINEMATIC_SETTLE_MS,
        transitionEasing: cubicEaseOut
      }));
    }, Math.round(CINEMATIC_PRIMARY_MS * 0.62));

    const doneTimeout = setTimeout(() => {
      if (cinematicSequenceRef.current !== sequenceId) {
        return;
      }

      cinematicActiveRef.current = false;
    }, Math.round(CINEMATIC_PRIMARY_MS * 0.62) + CINEMATIC_SETTLE_MS + 24);

    cinematicTimersRef.current.push(settleTimeout, doneTimeout);
  }, [cancelCinematicSequence, motionEnabled]);

  const triggerElevationPulse = useCallback((wardId) => {
    if (!wardId || !motionEnabled) {
      setElevationPulse({ wardId: '', intensity: 0 });
      return;
    }

    if (elevationPulseFrameRef.current) {
      cancelAnimationFrame(elevationPulseFrameRef.current);
      elevationPulseFrameRef.current = null;
    }

    const startedAt = performance.now();

    const frame = (timestamp) => {
      const elapsed = timestamp - startedAt;
      const progress = clamp(elapsed / ELEVATION_PULSE_MS, 0, 1);
      const pulse = Math.sin(Math.PI * progress) * 0.2;

      setElevationPulse({ wardId, intensity: pulse });

      if (progress < 1) {
        elevationPulseFrameRef.current = requestAnimationFrame(frame);
      } else {
        elevationPulseFrameRef.current = null;
        setElevationPulse({ wardId: '', intensity: 0 });
      }
    };

    elevationPulseFrameRef.current = requestAnimationFrame(frame);
  }, [motionEnabled]);

  const resetParallax = useCallback(() => {
    if (!shellRef.current) {
      return;
    }

    shellRef.current.style.setProperty('--parallax-x', '0px');
    shellRef.current.style.setProperty('--parallax-y', '0px');
  }, []);

  useEffect(() => {
    if (!ambientEffectsEnabled) {
      resetParallax();
    }
  }, [ambientEffectsEnabled, resetParallax]);

  const handleShellPointerMove = useCallback((event) => {
    if (!ambientEffectsEnabled || !shellRef.current) {
      return;
    }

    parallaxPointerRef.current = {
      x: event.clientX,
      y: event.clientY
    };

    if (parallaxFrameRef.current) {
      return;
    }

    parallaxFrameRef.current = requestAnimationFrame(() => {
      parallaxFrameRef.current = null;

      if (!shellRef.current) {
        return;
      }

      const normalizedX = (parallaxPointerRef.current.x / window.innerWidth) - 0.5;
      const normalizedY = (parallaxPointerRef.current.y / window.innerHeight) - 0.5;

      shellRef.current.style.setProperty('--parallax-x', `${(normalizedX * 9).toFixed(2)}px`);
      shellRef.current.style.setProperty('--parallax-y', `${(normalizedY * 7).toFixed(2)}px`);
    });
  }, [ambientEffectsEnabled]);

  const handleShellPointerLeave = useCallback(() => {
    if (parallaxFrameRef.current) {
      cancelAnimationFrame(parallaxFrameRef.current);
      parallaxFrameRef.current = null;
    }
    resetParallax();
  }, [resetParallax]);

  const handleLayerHover = useCallback((info) => {
    const feature = info.object || null;

    if (!feature) {
      clearHoverIntentTimer();
      hoverCandidateWardIdRef.current = '';
      hoverPendingRef.current = null;
      if (hoveredWardId) {
        setHoveredWardId('');
      }
      setHoverGlow({ wardId: '', intensity: 0 });
      hideHoverTooltip();
      return;
    }

    const wardId = getWardId(feature);
    if (!wardId) {
      return;
    }

    const x = Number.isFinite(info.x) ? info.x : 0;
    const y = Number.isFinite(info.y) ? info.y : 0;

    if (hoveredWardId === wardId) {
      showHoverTooltip(feature, x, y);
      return;
    }

    if (hoveredWardId && hoveredWardId !== wardId) {
      setHoveredWardId('');
      setHoverGlow({ wardId: '', intensity: 0 });
      hideHoverTooltip();
    }

    hoverPendingRef.current = { feature, wardId, x, y };

    if (hoverCandidateWardIdRef.current === wardId && hoverIntentTimeoutRef.current) {
      return;
    }

    clearHoverIntentTimer();
    hoverCandidateWardIdRef.current = wardId;

    hoverIntentTimeoutRef.current = setTimeout(() => {
      const pendingHover = hoverPendingRef.current;
      if (!pendingHover || pendingHover.wardId !== wardId) {
        return;
      }

      setHoveredWardId(wardId);
      animateHoverGlow(wardId);
      showHoverTooltip(pendingHover.feature, pendingHover.x, pendingHover.y);
      hoverIntentTimeoutRef.current = null;
    }, motionEnabled ? HOVER_INTENT_DELAY_MS : 0);
  }, [
    animateHoverGlow,
    clearHoverIntentTimer,
    hideHoverTooltip,
    hoveredWardId,
    motionEnabled,
    showHoverTooltip
  ]);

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

    triggerElevationPulse(wardId);

    if (!shouldFly) {
      return;
    }

    const lon = Number(properties.centroid_lon);
    const lat = Number(properties.centroid_lat);

    if (Number.isFinite(lon) && Number.isFinite(lat)) {
      startCinematicFocus(lon, lat);
    }
  }, [startCinematicFocus, triggerElevationPulse]);

  const onWardSelect = useCallback((ward) => {
    setActiveCluster('all');
    const feature = featuresByWardId.get(String(ward.ward_id ?? ''));

    if (feature) {
      pinFromFeature(feature, true);
      return;
    }

    const lon = Number(ward.centroid_lon);
    const lat = Number(ward.centroid_lat);
    const wardId = String(ward.ward_id ?? '');

    setSelectedWardId(wardId);
    setPinnedWard({
      ward_id: wardId,
      ward_name: ward.ward_name,
      value_per_sqm: Number(ward.value_per_sqm) || 0,
      growth: Number(ward.growth) || 0,
      zscore: Number(ward.zscore) || 0,
      cluster_id: ward.cluster_id,
      cluster_name: ward.cluster_name,
      significance_class: ward.significance_class,
      distance_km: Number(ward.distance_km) || 0
    });
    triggerElevationPulse(wardId);

    if (Number.isFinite(lon) && Number.isFinite(lat)) {
      startCinematicFocus(lon, lat);
    }
  }, [featuresByWardId, pinFromFeature, startCinematicFocus, triggerElevationPulse]);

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
      getLineWidth: (feature) => {
        const baseWidth = modeLineWidth(feature.properties || {}, displayMode);
        const wardId = getWardId(feature);

        if (wardId && wardId === hoverGlow.wardId) {
          return baseWidth + hoverGlow.intensity * 1.8;
        }

        return baseWidth;
      },
      getLineColor: (feature) => {
        const baseColor = modeLineColor(feature.properties || {}, displayMode);
        const wardId = getWardId(feature);

        if (wardId && wardId === hoverGlow.wardId) {
          return [
            interpolateChannel(baseColor[0], 255, 0.26 * hoverGlow.intensity),
            interpolateChannel(baseColor[1], 240, 0.26 * hoverGlow.intensity),
            interpolateChannel(baseColor[2], 194, 0.2 * hoverGlow.intensity),
            Math.min(255, baseColor[3] + Math.round(46 * hoverGlow.intensity))
          ];
        }

        return baseColor;
      },
      getFillColor: (feature) => modeFillColor(feature.properties || {}, displayMode),
      getElevation: (feature) => {
        const valuePerSqm = Number(feature.properties?.valuePerSqm) || 0;
        const wardId = getWardId(feature);

        let elevation = Math.sqrt(Math.max(valuePerSqm, 0)) * 10;

        if (wardId && wardId === hoverGlow.wardId) {
          elevation *= 1 + hoverGlow.intensity * 0.06;
        }

        if (wardId && wardId === elevationPulse.wardId) {
          elevation *= 1 + elevationPulse.intensity;
        }

        return elevation;
      },
      material,
      pickable: true,
      autoHighlight: false,
      onHover: handleLayerHover,
      onClick: (info) => {
        if (info.object) {
          pinFromFeature(info.object, true);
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
  }, [
    displayMode,
    elevationPulse,
    geojson,
    handleLayerHover,
    hoverGlow,
    pinFromFeature,
    selectedFeatureCollection,
    visibleFeatureCollection
  ]);

  const onViewStateChange = useCallback(({ viewState: nextViewState, interactionState }) => {
    const userInteracting = Boolean(
      interactionState?.isDragging
      || interactionState?.isPanning
      || interactionState?.isRotating
      || interactionState?.isZooming
    );

    if (userInteracting && cinematicActiveRef.current) {
      cancelCinematicSequence();
      setViewState(stripTransitionProps(nextViewState));
      return;
    }

    setViewState(nextViewState);
  }, [cancelCinematicSequence]);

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

  const hoverTooltipPlacement = useMemo(
    () => getTooltipPosition(hoverTooltip.x, hoverTooltip.y),
    [hoverTooltip.x, hoverTooltip.y]
  );

  const hoverTooltipProperties = hoverTooltip.feature?.properties || null;
  const hoverTooltipWardName = String(
    hoverTooltipProperties?.wardName
      || hoverTooltipProperties?.KGISWardName
      || 'Unknown ward'
  );

  return (
    <div
      className="app-shell"
      ref={shellRef}
      onPointerMove={handleShellPointerMove}
      onPointerLeave={handleShellPointerLeave}
    >
      <DeckGL
        viewState={viewState}
        onViewStateChange={onViewStateChange}
        controller={{
          dragRotate: true,
          touchRotate: true,
          inertia: true
        }}
        effects={[lightingEffect]}
        layers={layers}
      >
        <MapLibreMap mapStyle={MAP_STYLE} reuseMaps dragRotate touchPitch />
      </DeckGL>

      {hoverTooltip.feature ? (
        <div
          className={`hover-tooltip ${hoverTooltip.visible ? 'is-visible' : ''}`}
          style={{
            left: `${hoverTooltipPlacement.left}px`,
            top: `${hoverTooltipPlacement.top}px`
          }}
          aria-hidden="true"
        >
          <div className="tooltip-title">{hoverTooltipWardName}</div>
          <div>valuePerSqm: <strong>{formatNumber(hoverTooltipProperties?.valuePerSqm)}</strong></div>
          <div>growth: <strong>{formatGrowth(hoverTooltipProperties?.growth)}</strong></div>
          <div>zscore: <strong>{formatNumber(hoverTooltipProperties?.zscore, 3)}</strong></div>
          <div>cluster_id: <strong>{hoverTooltipProperties?.cluster_id ?? '-'}</strong></div>
          <div>
            Significance: <strong>{significanceLabel(hoverTooltipProperties?.significance_class)}</strong>
          </div>
        </div>
      ) : null}

      <div className="panel panel-title">
        <h1>Foundations of Data Science project</h1>
        <p>Faculty : Dr. Poornima S</p>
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
