import { CATEGORY_META, DHAKA_CENTER, DHAKA_CROSSINGS } from './mapConstants';

export const LEAFLET_HTML = `<!DOCTYPE html>
<html>
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
  <style>
    html, body, #map {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      background: #E9E2D9;
      position: relative;
      overflow: hidden;
    }
    #route-canvas {
      position: absolute;
      top: 0;
      left: 0;
      width: 100%;
      height: 100%;
      pointer-events: none;
      z-index: 401;
    }
    #user-overlay-layer {
      position: absolute;
      top: 0;
      left: 0;
      width: 100%;
      height: 100%;
      pointer-events: none;
      overflow: hidden;
      z-index: 405;
    }
    #user-overlay-layer .user-loc-wrap {
      position: absolute;
      top: 0;
      left: 0;
      will-change: transform;
    }
    body.night-mode, body.night-mode #map {
      background: #0B1120;
    }
    body.light-mode .leaflet-tile-pane {
      filter: saturate(65%) brightness(92%) contrast(105%);
    }
    body.light-mode.high-contrast .leaflet-tile-pane {
      filter: saturate(85%) brightness(90%) contrast(120%);
    }
    body.night-mode .leaflet-tile-pane {
      filter: invert(100%) hue-rotate(180deg) brightness(95%) contrast(90%);
    }
    body.night-mode.high-contrast .leaflet-tile-pane {
      filter: invert(100%) hue-rotate(180deg) brightness(88%) contrast(115%) saturate(1.15);
    }
    .leaflet-control-attribution {
      background: rgba(255, 255, 255, 0.85) !important;
      color: #64748B !important;
      font-size: 9px !important;
      margin-bottom: 76px !important;
      border-top-left-radius: 6px;
    }
    body.night-mode .leaflet-control-attribution {
      background: rgba(19, 28, 49, 0.85) !important;
      color: #94A3B8 !important;
    }
    .leaflet-control-attribution a {
      color: #2563EB !important;
    }
    body.night-mode .leaflet-control-attribution a {
      color: #60A5FA !important;
    }
    .figma-marker-wrap {
      position: relative;
      width: 48px;
      height: 54px;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .figma-marker-geofence {
      position: absolute;
      top: 2px;
      width: 44px;
      height: 44px;
      border-radius: 50%;
      border: 1.5px dashed var(--pin-color);
      background: color-mix(in srgb, var(--pin-color) 16%, transparent);
      pointer-events: none;
    }
    .figma-marker-teardrop {
      position: relative;
      width: 34px;
      height: 34px;
      border-radius: 50% 50% 50% 6px;
      background: var(--pin-color);
      transform: rotate(-45deg);
      box-shadow: 0 5px 10px rgba(15, 23, 42, 0.35);
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .figma-marker-core {
      width: 22px;
      height: 22px;
      border-radius: 50%;
      background: #FFFFFF;
      transform: rotate(45deg);
      display: flex;
      align-items: center;
      justify-content: center;
      color: var(--pin-color);
    }
    body.night-mode .figma-marker-core {
      background: #0F172A;
      border: 1.5px solid rgba(255, 255, 255, 0.88);
    }
    .figma-marker-verified {
      position: absolute;
      top: 0;
      right: 2px;
      z-index: 3;
      width: 16px;
      height: 16px;
      border-radius: 50%;
      background: #15803D;
      border: 1.5px solid #FFFFFF;
      display: flex;
      align-items: center;
      justify-content: center;
      color: #FFFFFF;
    }
    .figma-marker-yellow-ring {
      position: absolute;
      top: 0;
      width: 48px;
      height: 48px;
      border-radius: 50%;
      border: 2px solid #FACC15;
      pointer-events: none;
    }
    .tapped-pin-wrap {
      position: relative;
      width: 44px;
      height: 48px;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .tapped-pin-pulse {
      position: absolute;
      bottom: 2px;
      width: 26px;
      height: 12px;
      border-radius: 50%;
      background: rgba(59, 130, 246, 0.28);
      border: 1.5px solid #3B82F6;
    }
    .tapped-pin-head {
      position: relative;
      z-index: 2;
      width: 34px;
      height: 34px;
      border-radius: 50% 50% 50% 6px;
      background: #3B82F6;
      border: 2px solid #FFFFFF;
      transform: rotate(-45deg);
      box-shadow: 0 6px 14px rgba(37, 99, 235, 0.42);
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .tapped-pin-core {
      width: 12px;
      height: 12px;
      border-radius: 50%;
      background: #FFFFFF;
      transform: rotate(45deg);
    }
    .current-loc-dot {
      position: relative;
      z-index: 2;
      width: 18px;
      height: 18px;
      border-radius: 50%;
      background: #2563EB;
      border: 3px solid #FFFFFF;
      box-shadow: 0 0 0 6px rgba(37, 99, 235, 0.24);
    }
    .user-loc-wrap {
      position: relative;
      width: 76px;
      height: 76px;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .user-heading-cone {
      position: absolute;
      top: 0;
      left: 0;
      width: 76px;
      height: 76px;
      border-radius: 50%;
      background: conic-gradient(
        from -32deg at 50% 50%,
        rgba(59, 130, 246, 0.0) 0deg,
        rgba(59, 130, 246, 0.48) 24deg,
        rgba(59, 130, 246, 0.56) 32deg,
        rgba(59, 130, 246, 0.48) 40deg,
        rgba(59, 130, 246, 0.0) 64deg,
        transparent 64deg
      );
      -webkit-mask-image: radial-gradient(circle, rgba(0,0,0,1) 18%, rgba(0,0,0,0) 70%);
      mask-image: radial-gradient(circle, rgba(0,0,0,1) 18%, rgba(0,0,0,0) 70%);
      transform-origin: 50% 50%;
      display: none;
      pointer-events: none;
      z-index: 1;
    }
    .user-nav-puck {
      position: relative;
      z-index: 3;
      width: 40px;
      height: 40px;
      border-radius: 50%;
      background: rgba(37, 99, 235, 0.92);
      border: 2.5px solid #FFFFFF;
      box-shadow: 0 4px 14px rgba(15, 23, 42, 0.45), 0 0 0 6px rgba(59, 130, 246, 0.28);
      display: none;
      align-items: center;
      justify-content: center;
      transform-origin: 50% 50%;
    }
    .user-loc-wrap.nav-active .current-loc-dot,
    .user-loc-wrap.nav-active .user-heading-cone {
      display: none !important;
    }
    .user-loc-wrap.nav-active .user-nav-puck {
      display: flex;
    }
    @keyframes dangerPulse {
      0% { stroke-opacity: 0.9; fill-opacity: 0.22; }
      50% { stroke-opacity: 0.45; fill-opacity: 0.08; }
      100% { stroke-opacity: 0.9; fill-opacity: 0.22; }
    }
    .danger-radius-ring {
      animation: dangerPulse 2.1s ease-in-out infinite;
    }
    .crossing-pill {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 3px 7px;
      border-radius: 999px;
      font-family: -apple-system, BlinkMacSystemFont, sans-serif;
      font-size: 10px;
      font-weight: 700;
      white-space: nowrap;
      border: 1.5px solid #FFFFFF;
      box-shadow: 0 3px 8px rgba(15, 23, 42, 0.35);
      color: #FFFFFF;
    }
    .crossing-pill.safe {
      background: #10B981;
    }
    .crossing-pill.unsafe {
      background: #F97316;
    }
  </style>
</head>
<body class="night-mode">
  <div id="map"></div>
  <canvas id="route-canvas"></canvas>
  <div id="user-overlay-layer">
    <div id="user-loc-wrap" class="user-loc-wrap">
      <div id="user-heading-cone" class="user-heading-cone"></div>
      <div class="current-loc-dot"></div>
      <div id="user-nav-puck" class="user-nav-puck">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
          <path d="M12 3L4.5 19.5L12 15.8L19.5 19.5L12 3Z" fill="#FFFFFF" stroke="#FFFFFF" stroke-width="1.2" stroke-linejoin="round"/>
        </svg>
      </div>
    </div>
  </div>
  <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
  <script src="https://unpkg.com/leaflet-rotate@0.2.8/dist/leaflet-rotate-src.js"></script>
  <script>
    const CATEGORY_META = ${JSON.stringify(CATEGORY_META)};
    const DHAKA_CROSSINGS = ${JSON.stringify(DHAKA_CROSSINGS)};

    const map = L.map('map', {
      center: [${DHAKA_CENTER.latitude}, ${DHAKA_CENTER.longitude}],
      zoom: 13,
      zoomControl: false,
      attributionControl: true,
      zoomAnimation: false,
      preferCanvas: true,
      rotate: true,
      touchRotate: true,
      shiftKeyRotate: true,
      rotateControl: false
    });

    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19
    }).addTo(map);

    let lastUserLat = ${DHAKA_CENTER.latitude};
    let lastUserLng = ${DHAKA_CENTER.longitude};

    const userMarker = {
      setLatLng: function(latlng) {
        if (Array.isArray(latlng) && latlng.length >= 2) {
          lastUserLat = latlng[0];
          lastUserLng = latlng[1];
          updateUserOverlayPosition();
        }
      }
    };

    function updateUserOverlayPosition() {
      var wrap = document.getElementById('user-loc-wrap');
      if (!wrap) return;
      var pt = map.latLngToContainerPoint([lastUserLat, lastUserLng]);
      wrap.style.transform = 'translate3d(' + (pt.x - 38) + 'px,' + (pt.y - 38) + 'px,0)';
    }

    const routeCanvas = document.getElementById('route-canvas');
    const routeCtx = routeCanvas ? routeCanvas.getContext('2d') : null;
    let activeRouteSpecs = [];

    function resizeRouteCanvas() {
      if (!routeCanvas) return;
      var dpr = window.devicePixelRatio || 1;
      var w = window.innerWidth || 1;
      var h = window.innerHeight || 1;
      if (routeCanvas.width !== Math.round(w * dpr) || routeCanvas.height !== Math.round(h * dpr)) {
        routeCanvas.width = Math.round(w * dpr);
        routeCanvas.height = Math.round(h * dpr);
      }
    }

    function drawRouteCanvas() {
      if (!routeCanvas || !routeCtx) return;
      resizeRouteCanvas();
      var dpr = window.devicePixelRatio || 1;
      routeCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      routeCtx.clearRect(0, 0, routeCanvas.width / dpr, routeCanvas.height / dpr);
      if (!Array.isArray(activeRouteSpecs) || activeRouteSpecs.length === 0) return;

      activeRouteSpecs.forEach(function(spec) {
        if (!Array.isArray(spec.coords) || spec.coords.length < 2) return;
        routeCtx.save();
        routeCtx.beginPath();
        for (var i = 0; i < spec.coords.length; i++) {
          var pt = map.latLngToContainerPoint(spec.coords[i]);
          if (i === 0) {
            routeCtx.moveTo(pt.x, pt.y);
          } else {
            routeCtx.lineTo(pt.x, pt.y);
          }
        }
        routeCtx.strokeStyle = spec.color;
        routeCtx.lineWidth = spec.weight;
        routeCtx.globalAlpha = spec.opacity;
        routeCtx.lineCap = 'round';
        routeCtx.lineJoin = 'round';
        if (Array.isArray(spec.dash) && spec.dash.length > 0) {
          routeCtx.setLineDash(spec.dash);
        } else {
          routeCtx.setLineDash([]);
        }
        routeCtx.stroke();
        routeCtx.restore();
      });
    }

    window.addEventListener('resize', drawRouteCanvas);

    const hazardLayer = L.layerGroup().addTo(map);
    const crossingsLayer = L.layerGroup().addTo(map);
    const dangerRingsLayer = L.layerGroup().addTo(map);
    let tappedPinMarker = null;
    let isNavMode = false;
    let navAutoFollow = false;
    let lastUserHeading = null;

    function updateUserOrientationVisual() {
      var wrap = document.getElementById('user-loc-wrap');
      var cone = document.getElementById('user-heading-cone');
      var puck = document.getElementById('user-nav-puck');
      if (wrap) {
        wrap.classList.toggle('nav-active', !!isNavMode);
      }
      var mapBearing = typeof map.getBearing === 'function' ? map.getBearing() : 0;
      if (typeof lastUserHeading === 'number' && isFinite(lastUserHeading)) {
        var screenAngle = (lastUserHeading + mapBearing + 360) % 360;
        if (cone && !isNavMode) {
          cone.style.display = 'block';
          cone.style.transform = 'rotate(' + screenAngle + 'deg)';
        }
        if (puck) {
          puck.style.transform = 'rotate(' + screenAngle + 'deg)';
        }
      } else {
        if (cone) cone.style.display = 'none';
        if (puck) puck.style.transform = 'rotate(0deg)';
      }
    }

    map.on('rotate zoom move moveend zoomend viewreset resize', function() {
      drawRouteCanvas();
      updateUserOverlayPosition();
      updateUserOrientationVisual();
    });
    updateUserOverlayPosition();

    // FR-17: Render Dhaka safe zebra crossings vs unsafe footbridge indicators
    function renderCrossingsLayer() {
      crossingsLayer.clearLayers();
      if (!Array.isArray(DHAKA_CROSSINGS)) return;
      DHAKA_CROSSINGS.forEach(function(c) {
        const isSafe = c.status === 'safe';
        const iconSymbol = c.type === 'zebra_crossing' ? '🚶' : '🌉';
        const pillIcon = L.divIcon({
          className: '',
          iconSize: [118, 24],
          iconAnchor: [59, 12],
          html:
            '<div class="crossing-pill ' + (isSafe ? 'safe' : 'unsafe') + '">' +
              '<span>' + iconSymbol + '</span>' +
              '<span>' + c.badgeLabel + '</span>' +
            '</div>'
        });
        const marker = L.marker([c.latitude, c.longitude], { icon: pillIcon }).addTo(crossingsLayer);
        marker.bindPopup(
          '<strong>' + c.name + '</strong><br/>' +
          '<span style="color:' + (isSafe ? '#059669' : '#EA580C') + ';font-weight:700;">' +
            c.badgeLabel +
          '</span><br/>' + c.note
        );
      });
    }
    renderCrossingsLayer();

    window.toggleCrossingsLayer = function(visible) {
      if (visible) {
        if (!map.hasLayer(crossingsLayer)) crossingsLayer.addTo(map);
      } else {
        if (map.hasLayer(crossingsLayer)) map.removeLayer(crossingsLayer);
      }
    };

    window.renderDangerRings = function(enabled, hazards) {
      dangerRingsLayer.clearLayers();
      if (!enabled || !Array.isArray(hazards)) return;
      hazards.forEach(function(h) {
        if (
          h.severity === 'Critical' &&
          h.status !== 'resolved' &&
          typeof h.latitude === 'number' &&
          typeof h.longitude === 'number'
        ) {
          L.circle([h.latitude, h.longitude], {
            radius: 250,
            color: '#EF4444',
            weight: 2,
            dashArray: '6 5',
            fillColor: '#EF4444',
            fillOpacity: 0.18,
            className: 'danger-radius-ring',
            interactive: false
          }).addTo(dangerRingsLayer);
        }
      });
    };

    const tappedPinIcon = L.divIcon({
      className: '',
      iconSize: [44, 48],
      iconAnchor: [22, 42],
      html:
        '<div class="tapped-pin-wrap">' +
          '<span class="tapped-pin-pulse"></span>' +
          '<div class="tapped-pin-head">' +
            '<div class="tapped-pin-core"></div>' +
          '</div>' +
        '</div>'
    });

    window.clearTappedPin = function() {
      if (tappedPinMarker) {
        map.removeLayer(tappedPinMarker);
        tappedPinMarker = null;
      }
    };

    window.placeTappedPin = function(lat, lng) {
      window.clearTappedPin();
      tappedPinMarker = L.marker([lat, lng], {
        icon: tappedPinIcon,
        draggable: true
      }).addTo(map);

      // NFR-18: Allow fine-tuning pin placement in low-GPS alleys via dragend
      tappedPinMarker.on('dragend', function(ev) {
        const pos = ev.target.getLatLng();
        if (window.ReactNativeWebView && pos) {
          window.ReactNativeWebView.postMessage(JSON.stringify({
            type: 'PIN_DRAGGED',
            latitude: pos.lat,
            longitude: pos.lng
          }));
        }
      });
    };

    window.clearSafeRoute = function() {
      activeRouteSpecs = [];
      drawRouteCanvas();
    };

    window.renderSafeRoute = function(coords) {
      activeRouteSpecs = [];
      if (!Array.isArray(coords) || coords.length < 2) {
        drawRouteCanvas();
        return;
      }

      activeRouteSpecs = [
        { coords: coords, color: '#34D399', weight: 12, opacity: 0.28 },
        { coords: coords, color: '#10B981', weight: 6, opacity: 0.95 }
      ];
      drawRouteCanvas();

      try {
        map.fitBounds(L.latLngBounds(coords), {
          paddingTopLeft: [48, 175],
          paddingBottomRight: [48, 250],
          maxZoom: 16,
          animate: false
        });
        drawRouteCanvas();
      } catch (e) {}
    };

    window.renderRouteOptions = function(routes, selectedId, shouldFitBounds) {
      activeRouteSpecs = [];
      if (!Array.isArray(routes) || routes.length === 0) {
        drawRouteCanvas();
        return;
      }

      const allLatLngs = [];

      // First pass: draw unselected alternative routes underneath
      routes.forEach(function(route) {
        if (!Array.isArray(route.coordinates) || route.coordinates.length < 2) return;
        route.coordinates.forEach(function(pt) {
          allLatLngs.push(pt);
        });
        if (route.id === selectedId) return;

        const isSafest = route.id === 'safest' || route.label === 'Safest Route';
        const altColor = isSafest
          ? '#10B981'
          : (route.riskScore > 0 ? '#F59E0B' : '#3B82F6');

        activeRouteSpecs.push({
          coords: route.coordinates,
          color: altColor,
          weight: 4,
          opacity: 0.5,
          dash: [8, 6]
        });
      });

      // Second pass: draw active selected route on top with glow
      const selectedRoute =
        routes.find(function(r) { return r.id === selectedId; }) || routes[0];

      if (selectedRoute && Array.isArray(selectedRoute.coordinates) && selectedRoute.coordinates.length >= 2) {
        const isSafest =
          selectedRoute.id === 'safest' || selectedRoute.label === 'Safest Route';
        const mainColor = isSafest
          ? '#10B981'
          : (selectedRoute.riskScore > 0 ? '#F59E0B' : '#3B82F6');
        const glowColor = isSafest
          ? '#34D399'
          : (selectedRoute.riskScore > 0 ? '#FBBF24' : '#60A5FA');

        activeRouteSpecs.push({
          coords: selectedRoute.coordinates,
          color: glowColor,
          weight: 12,
          opacity: 0.28
        });

        activeRouteSpecs.push({
          coords: selectedRoute.coordinates,
          color: mainColor,
          weight: 6,
          opacity: 0.96
        });
      }

      if (shouldFitBounds && allLatLngs.length >= 2) {
        try {
          const bounds = L.latLngBounds(allLatLngs);
          map.fitBounds(bounds, {
            paddingTopLeft: [48, 185],
            paddingBottomRight: [48, 275],
            maxZoom: 16,
            animate: false
          });
        } catch (e) {}
      }
      drawRouteCanvas();
    };

    window.updateUserHeading = function(heading) {
      if (typeof heading === 'number' && isFinite(heading)) {
        lastUserHeading = heading;
        updateUserOrientationVisual();
      }
    };

    window.updateUserLocation = function(lat, lng, heading) {
      if (typeof lat === 'number' && typeof lng === 'number') {
        userMarker.setLatLng([lat, lng]);
      }
      if (typeof heading === 'number' && isFinite(heading)) {
        lastUserHeading = heading;
      }
      updateUserOrientationVisual();
    };

    window.focusUserLocation = function(lat, lng, zoom) {
      if (typeof lat === 'number' && typeof lng === 'number') {
        userMarker.setLatLng([lat, lng]);
        map.setView([lat, lng], typeof zoom === 'number' ? zoom : 15, { animate: true });
        updateUserOverlayPosition();
      }
    };

    window.startNavigationCamera = function(lat, lng, bearing) {
      isNavMode = true;
      navAutoFollow = true;
      if (typeof lat === 'number' && typeof lng === 'number') {
        userMarker.setLatLng([lat, lng]);
        map.setView([lat, lng], 17, { animate: true });
      }
      if (typeof bearing === 'number' && isFinite(bearing) && typeof map.setBearing === 'function') {
        try {
          map.setBearing((360 - (bearing % 360)) % 360);
        } catch (e) {}
      }
      updateUserOverlayPosition();
      updateUserOrientationVisual();
    };

    window.updateNavigationCamera = function(lat, lng, bearing) {
      if (typeof lat === 'number' && typeof lng === 'number') {
        userMarker.setLatLng([lat, lng]);
      }
      if (!isNavMode || !navAutoFollow) return;
      if (typeof lat === 'number' && typeof lng === 'number') {
        const targetZoom = Math.max(map.getZoom(), 17);
        map.setView([lat, lng], targetZoom, { animate: true });
      }
      if (typeof bearing === 'number' && isFinite(bearing) && typeof map.setBearing === 'function') {
        try {
          map.setBearing((360 - (bearing % 360)) % 360);
        } catch (e) {}
      }
      updateUserOverlayPosition();
      updateUserOrientationVisual();
    };

    window.recenterNavigationCamera = function(lat, lng, bearing) {
      if (!isNavMode) return;
      navAutoFollow = true;
      if (typeof lat === 'number' && typeof lng === 'number') {
        userMarker.setLatLng([lat, lng]);
        map.setView([lat, lng], 17, { animate: true });
      }
      if (typeof bearing === 'number' && isFinite(bearing) && typeof map.setBearing === 'function') {
        try {
          map.setBearing((360 - (bearing % 360)) % 360);
        } catch (e) {}
      }
      updateUserOverlayPosition();
      updateUserOrientationVisual();
    };

    window.stopNavigationCamera = function() {
      isNavMode = false;
      navAutoFollow = false;
      if (typeof map.setBearing === 'function') {
        try {
          map.setBearing(0);
        } catch (e) {}
      }
      updateUserOverlayPosition();
      updateUserOrientationVisual();
    };

    window.setMapTheme = function(isNight, isHighContrast) {
      document.body.classList.toggle('night-mode', !!isNight);
      document.body.classList.toggle('light-mode', !isNight);
      document.body.classList.toggle('high-contrast', !!isHighContrast);
    };

    window.recenterDhaka = function() {
      map.setView([${DHAKA_CENTER.latitude}, ${DHAKA_CENTER.longitude}], 13, { animate: true });
      userMarker.setLatLng([${DHAKA_CENTER.latitude}, ${DHAKA_CENTER.longitude}]);
    };

    window.focusHazard = function(lat, lng) {
      map.setView([lat, lng], 15, { animate: true });
    };

    window.renderHazards = function(hazards) {
      hazardLayer.clearLayers();
      if (!Array.isArray(hazards)) return;

      hazards.forEach(function(h) {
        if (typeof h.latitude !== 'number' || typeof h.longitude !== 'number') return;
        const meta = CATEGORY_META[h.category] || CATEGORY_META.pothole_manhole;
        const color = meta.color;
        const isVerified = h.status === 'crowd_verified' || (typeof h.confirmations === 'number' && h.confirmations >= 3);
        const showYellowRing = h.category === 'pothole_manhole' || isVerified;
        const yellowRingHtml = showYellowRing
          ? '<div class="figma-marker-yellow-ring"></div>'
          : '';
        const verifiedHtml = isVerified
          ? '<div class="figma-marker-verified"><svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg></div>'
          : '';

        const icon = L.divIcon({
          className: '',
          iconSize: [48, 54],
          iconAnchor: [24, 48],
          html:
            '<div class="figma-marker-wrap" style="--pin-color:' + color + ';">' +
              '<div class="figma-marker-geofence"></div>' +
              yellowRingHtml +
              '<div class="figma-marker-teardrop">' +
                '<div class="figma-marker-core">' +
                  '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
                    meta.svgPath +
                  '</svg>' +
                '</div>' +
              '</div>' +
              verifiedHtml +
            '</div>'
        });

        const marker = L.marker([h.latitude, h.longitude], { icon: icon }).addTo(hazardLayer);

        marker.on('click', function(ev) {
          if (ev && ev.originalEvent) {
            ev.originalEvent.stopPropagation();
          }
          window.clearTappedPin();
          if (window.ReactNativeWebView) {
            window.ReactNativeWebView.postMessage(JSON.stringify({
              type: 'select',
              id: h.id
            }));
          }
        });
      });
    };

    map.on('dragstart', function() {
      if (isNavMode && navAutoFollow) {
        navAutoFollow = false;
        if (window.ReactNativeWebView) {
          window.ReactNativeWebView.postMessage(JSON.stringify({
            type: 'navPanned'
          }));
        }
      }
    });

    map.on('moveend', function() {
      const c = map.getCenter();
      if (window.ReactNativeWebView) {
        window.ReactNativeWebView.postMessage(JSON.stringify({
          type: 'region',
          latitude: c.lat,
          longitude: c.lng
        }));
      }
    });

    function postMapTap(latlng) {
      if (isNavMode) return;
      window.placeTappedPin(latlng.lat, latlng.lng);
      if (window.ReactNativeWebView) {
        window.ReactNativeWebView.postMessage(JSON.stringify({
          type: 'mapTap',
          latitude: latlng.lat,
          longitude: latlng.lng
        }));
      }
    }

    map.on('contextmenu', function(e) {
      postMapTap(e.latlng);
    });

    map.on('click', function(e) {
      postMapTap(e.latlng);
    });
  </script>
</body>
</html>`;
