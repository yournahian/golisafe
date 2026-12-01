import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  Image,
  Modal,
  Platform,
  ScrollView,
  StatusBar,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import * as Location from 'expo-location';
import * as Notifications from 'expo-notifications';
import * as Speech from 'expo-speech';
import Svg, { Circle, Ellipse, Path } from 'react-native-svg';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import type {
  HazardCategory,
  HazardRecord,
  SafeRouteOption,
} from '../../../../packages/shared/api-contract';
import AlertsModal from '../components/Alerts/AlertsModal';
import AuthModal, { type AuthUser } from '../components/Auth/AuthModal';
import {
  DEFAULT_HAZARD_FILTERS,
  FilterModal,
  type HazardFilterState,
} from '../components/Filter/FilterModal';
import ProfileModal from '../components/Profile/ProfileModal';
import QuickReportModal, {
  type QuickReportHazardPayload,
} from '../components/Report/QuickReportModal';
import { TRANSLATIONS, type Language } from '../i18n/translations';
import {
  confirmHazard,
  createHazard,
  fetchDeviceTrust,
  fetchHazards,
  fetchSafeRoutes,
  resolveHazard,
  type DeviceTrustProfile,
} from '../services/api';
import { subscribeToHazardChanges } from '../services/realtime';
import {
  CATEGORY_META,
  DARK_THEME,
  DHAKA_CENTER,
  DHAKA_SEED_HAZARDS,
  DHAKA_STREETS,
  LIGHT_THEME,
  MODULE_ORDER,
  UI_COPY,
} from './mapConstants';
import {
  computeDistanceMeters,
  findNearbyCorridorHazards,
  resolveDhakaTappedLocation,
  reverseGeocodeOsm,
  type TappedLocationState,
} from './mapGeoUtils';
import { styles } from './MapScreen.styles';
import FullReportScreen, { type FullReportDraft } from './FullReportScreen';
import HazardDetailsScreen from './HazardDetailsScreen';
import BottomNavBar from '../components/BottomNavBar';
import AppDialog, { type AppDialogConfig } from '../components/AppDialog';
import { LEAFLET_HTML } from './mapTemplate';

try {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowAlert: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
} catch {
  // Notification handler optional on unsupported runtimes
}

const PROXIMITY_RADIUS_METERS = 100;

function isDeviceNightHours(): boolean {
  const hour = new Date().getHours();
  return hour >= 18 || hour < 6;
}

function computeBearingDegrees(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const toDeg = (r: number) => (r * 180) / Math.PI;
  const dLon = toRad(lon2 - lon1);
  const y = Math.sin(dLon) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(dLon);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

function smallestAngleDiff(a: number, b: number): number {
  const diff = Math.abs(a - b) % 360;
  return diff > 180 ? 360 - diff : diff;
}

type NavTurnType = 'straight' | 'left' | 'right' | 'arrive';

interface NavProgress {
  remainingMeters: number;
  remainingMin: number;
  distToRouteMeters: number;
  distToDestMeters: number;
  arrived: boolean;
  turnType: NavTurnType;
  distToTurnMeters: number;
  instruction: string;
  routeBearing: number | null;
  speechKey: string;
}

function formatNavDist(meters: number, locale: Language): string {
  if (meters >= 1000) {
    const km = (meters / 1000).toFixed(1);
    return locale === 'bn' ? `${km} কিমি` : `${km} km`;
  }
  const rounded = meters < 50 ? Math.max(5, Math.round(meters / 5) * 5) : Math.round(meters / 10) * 10;
  return locale === 'bn' ? `${rounded} মি` : `${rounded} m`;
}

function computeNavProgress(
  coords: [number, number][],
  userLat: number,
  userLng: number,
  isDrive: boolean,
  locale: Language,
): NavProgress | null {
  if (!Array.isArray(coords) || coords.length < 2) return null;

  let nearestIdx = 0;
  let nearestDist = Infinity;
  for (let i = 0; i < coords.length; i++) {
    const d = computeDistanceMeters(userLat, userLng, coords[i][0], coords[i][1]);
    if (d < nearestDist) {
      nearestDist = d;
      nearestIdx = i;
    }
  }

  let remainingMeters = 0;
  for (let i = nearestIdx; i < coords.length - 1; i++) {
    remainingMeters += computeDistanceMeters(
      coords[i][0],
      coords[i][1],
      coords[i + 1][0],
      coords[i + 1][1],
    );
  }
  const lastPt = coords[coords.length - 1];
  const distToDestMeters = computeDistanceMeters(userLat, userLng, lastPt[0], lastPt[1]);
  const totalRem = Math.max(distToDestMeters, remainingMeters);
  const arrived = distToDestMeters <= 28 || totalRem <= 25;
  const remainingMin = arrived
    ? 0
    : Math.max(1, Math.round(totalRem / (isDrive ? 380 : 78)));

  let routeBearing: number | null = null;
  for (let i = nearestIdx; i < coords.length - 1; i++) {
    const segLen = computeDistanceMeters(
      coords[i][0],
      coords[i][1],
      coords[i + 1][0],
      coords[i + 1][1],
    );
    if (segLen >= 6) {
      routeBearing = computeBearingDegrees(
        coords[i][0],
        coords[i][1],
        coords[i + 1][0],
        coords[i + 1][1],
      );
      break;
    }
  }

  let turnType: NavTurnType = arrived ? 'arrive' : 'straight';
  let distToTurnMeters = Math.round(totalRem);

  if (!arrived) {
    let accum = 0;
    let prevBearing: number | null = null;
    for (let i = nearestIdx; i < coords.length - 1; i++) {
      const segLen = computeDistanceMeters(
        coords[i][0],
        coords[i][1],
        coords[i + 1][0],
        coords[i + 1][1],
      );
      if (segLen < 8) {
        accum += segLen;
        continue;
      }
      const b = computeBearingDegrees(
        coords[i][0],
        coords[i][1],
        coords[i + 1][0],
        coords[i + 1][1],
      );
      if (prevBearing !== null) {
        const delta = ((b - prevBearing + 540) % 360) - 180;
        if (Math.abs(delta) >= 35) {
          turnType = delta > 0 ? 'right' : 'left';
          distToTurnMeters = Math.max(10, Math.round(accum));
          break;
        }
      }
      prevBearing = b;
      accum += segLen;
    }
  }

  const distLabel = formatNavDist(distToTurnMeters, locale);
  let instruction = '';
  let speechKey = '';
  if (turnType === 'arrive') {
    instruction =
      locale === 'bn' ? 'আপনি গন্তব্যে পৌঁছে গেছেন!' : 'You have arrived!';
    speechKey = 'arrive';
  } else if (turnType === 'left') {
    instruction =
      locale === 'bn'
        ? `${distLabel} পর বামে ঘুরুন`
        : `Turn left in ${distLabel}`;
    speechKey = `left-${Math.round(distToTurnMeters / 40)}`;
  } else if (turnType === 'right') {
    instruction =
      locale === 'bn'
        ? `${distLabel} পর ডানে ঘুরুন`
        : `Turn right in ${distLabel}`;
    speechKey = `right-${Math.round(distToTurnMeters / 40)}`;
  } else {
    instruction =
      locale === 'bn'
        ? `${distLabel} সোজা এগিয়ে যান`
        : `Continue straight for ${distLabel}`;
    speechKey = `straight-${Math.round(distToTurnMeters / 100)}`;
  }

  return {
    remainingMeters: Math.round(totalRem),
    remainingMin,
    distToRouteMeters: Math.round(nearestDist),
    distToDestMeters: Math.round(distToDestMeters),
    arrived,
    turnType,
    distToTurnMeters,
    instruction,
    routeBearing,
    speechKey,
  };
}

type ViewMode = 'all' | 'pedestrian_night' | 'driver_biker';
type CategoryFilter = 'all' | HazardCategory;
type BottomTab = 'map' | 'alerts' | 'report';

interface ProximityAlertState {
  hazard: HazardRecord;
  distanceMeters: number;
  isNightPriority: boolean;
}

type MapUiIconName =
  | 'user'
  | 'shield-user'
  | 'search'
  | 'options'
  | 'warning'
  | 'location'
  | 'add'
  | 'remove'
  | 'layers'
  | 'locate'
  | 'git-branch'
  | 'map'
  | 'notifications'
  | 'navigate'
  | 'volume-on'
  | 'volume-off'
  | 'turn-left'
  | 'turn-right'
  | 'turn-straight'
  | 'flag';

function MapUiIcon({
  name,
  size = 18,
  color = '#F8FAFC',
}: {
  name: MapUiIconName;
  size?: number;
  color?: string;
}) {
  switch (name) {
    case 'user':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Circle cx={12} cy={8} r={3.6} stroke={color} strokeWidth={2} />
          <Path
            d="M5 20a7 7 0 0 1 14 0"
            stroke={color}
            strokeWidth={2}
            strokeLinecap="round"
          />
        </Svg>
      );
    case 'shield-user':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Path
            d="M12 2.5 4.5 5.5v5.8c0 5 3.2 9.5 7.5 10.5 4.3-1 7.5-5.5 7.5-10.5V5.5L12 2.5Z"
            stroke={color}
            strokeWidth={1.9}
            strokeLinejoin="round"
          />
          <Path
            d="m9 12 2 2 4-4"
            stroke={color}
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </Svg>
      );
    case 'search':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Circle cx={11} cy={11} r={7} stroke={color} strokeWidth={2} />
          <Path
            d="m16.5 16.5 4.5 4.5"
            stroke={color}
            strokeWidth={2}
            strokeLinecap="round"
          />
        </Svg>
      );
    case 'options':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Path
            d="M4 6h16M4 12h16M4 18h16"
            stroke={color}
            strokeWidth={2}
            strokeLinecap="round"
          />
          <Circle cx={9} cy={6} r={2} fill={color} />
          <Circle cx={15} cy={12} r={2} fill={color} />
          <Circle cx={9} cy={18} r={2} fill={color} />
        </Svg>
      );
    case 'warning':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Path
            d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"
            stroke={color}
            strokeWidth={1.9}
            strokeLinejoin="round"
          />
          <Path
            d="M12 9v4.2M12 16.8h.01"
            stroke={color}
            strokeWidth={2}
            strokeLinecap="round"
          />
        </Svg>
      );
    case 'location':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Path
            d="M12 2.5c-3.9 0-7 3.1-7 7 0 5.2 7 12 7 12s7-6.8 7-12c0-3.9-3.1-7-7-7Z"
            stroke={color}
            strokeWidth={1.9}
          />
          <Circle cx={12} cy={9.5} r={2.4} stroke={color} strokeWidth={1.9} />
        </Svg>
      );
    case 'add':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Path
            d="M12 5v14M5 12h14"
            stroke={color}
            strokeWidth={2.4}
            strokeLinecap="round"
          />
        </Svg>
      );
    case 'remove':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Path
            d="M5 12h14"
            stroke={color}
            strokeWidth={2.4}
            strokeLinecap="round"
          />
        </Svg>
      );
    case 'layers':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Path
            d="M12 3 2.5 7.8 12 12.6l9.5-4.8L12 3Z"
            stroke={color}
            strokeWidth={1.8}
            strokeLinejoin="round"
          />
          <Path
            d="m2.5 12.6 9.5 4.8 9.5-4.8M2.5 17.2 12 22l9.5-4.8"
            stroke={color}
            strokeWidth={1.8}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </Svg>
      );
    case 'locate':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Circle cx={12} cy={12} r={5} stroke={color} strokeWidth={2} />
          <Path
            d="M12 2v3M12 19v3M2 12h3M19 12h3"
            stroke={color}
            strokeWidth={2}
            strokeLinecap="round"
          />
        </Svg>
      );
    case 'git-branch':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Circle cx={6} cy={6} r={2.2} stroke={color} strokeWidth={1.9} />
          <Circle cx={6} cy={18} r={2.2} stroke={color} strokeWidth={1.9} />
          <Circle cx={18} cy={8.5} r={2.2} stroke={color} strokeWidth={1.9} />
          <Path
            d="M6 8.2v7.6M6 8.5c0 3 3 4.5 6 4.5h3.8"
            stroke={color}
            strokeWidth={1.9}
            strokeLinecap="round"
          />
        </Svg>
      );
    case 'map':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Path
            d="M9 4 3 6.8v13.2L9 17.2l6 2.8 6-2.8V4l-6 2.8L9 4Z"
            stroke={color}
            strokeWidth={1.8}
            strokeLinejoin="round"
          />
          <Path
            d="M9 4v13.2M15 6.8V20"
            stroke={color}
            strokeWidth={1.8}
            strokeLinecap="round"
          />
        </Svg>
      );
    case 'notifications':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Path
            d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"
            stroke={color}
            strokeWidth={1.8}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <Path
            d="M13.7 21a2 2 0 0 1-3.4 0"
            stroke={color}
            strokeWidth={1.8}
            strokeLinecap="round"
          />
        </Svg>
      );
    case 'navigate':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Path
            d="M12 3 4.5 20.5 12 16.5l7.5 4L12 3Z"
            fill={color}
            stroke={color}
            strokeWidth={1.6}
            strokeLinejoin="round"
          />
        </Svg>
      );
    case 'volume-on':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Path
            d="M11 5 6 9H3v6h3l5 4V5Z"
            stroke={color}
            strokeWidth={1.9}
            strokeLinejoin="round"
          />
          <Path
            d="M15.5 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12"
            stroke={color}
            strokeWidth={1.9}
            strokeLinecap="round"
          />
        </Svg>
      );
    case 'volume-off':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Path
            d="M11 5 6 9H3v6h3l5 4V5Z"
            stroke={color}
            strokeWidth={1.9}
            strokeLinejoin="round"
          />
          <Path
            d="m16 9 5 6M21 9l-5 6"
            stroke={color}
            strokeWidth={1.9}
            strokeLinecap="round"
          />
        </Svg>
      );
    case 'turn-left':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Path
            d="M15 20v-8a4 4 0 0 0-4-4H5"
            stroke={color}
            strokeWidth={2.4}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <Path
            d="m9 4-4 4 4 4"
            stroke={color}
            strokeWidth={2.4}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </Svg>
      );
    case 'turn-right':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Path
            d="M9 20v-8a4 4 0 0 1 4-4h6"
            stroke={color}
            strokeWidth={2.4}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <Path
            d="m15 4 4 4-4 4"
            stroke={color}
            strokeWidth={2.4}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </Svg>
      );
    case 'turn-straight':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Path
            d="M12 20V5"
            stroke={color}
            strokeWidth={2.4}
            strokeLinecap="round"
          />
          <Path
            d="m7 9 5-5 5 5"
            stroke={color}
            strokeWidth={2.4}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </Svg>
      );
    case 'flag':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Path
            d="M5 21V4m0 0h11l-2 4.5 2 4.5H5"
            stroke={color}
            strokeWidth={2.1}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </Svg>
      );
  }
}

function HazardCategoryIcon({
  category,
  color,
  size = 16,
}: {
  category: HazardCategory;
  color: string;
  size?: number;
}) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {category === 'extortion_spot' && (
        <>
          <Path d="M8.2 3h7.6L21 8.2v7.6L15.8 21H8.2L3 15.8V8.2L8.2 3Z" />
          <Path d="M12 7.5v5.5" />
          <Circle cx={12} cy={16.2} r={0.8} fill={color} />
        </>
      )}
      {category === 'unlit_alley' && (
        <>
          <Path d="M6 21V6.5a2.5 2.5 0 0 1 2.5-2.5H13" />
          <Path d="M10.5 4h5l1.5 2.5h-8L10.5 4Z" />
          <Path d="M4 21h5" />
          <Path d="M16.5 10.5a3.5 3.5 0 1 0 3.5 4.2 2.8 2.8 0 0 1-3.5-4.2Z" />
        </>
      )}
      {category === 'waterlogging' && (
        <>
          <Path d="M12 3.5 9.2 7.2a3.5 3.5 0 1 0 5.6 0L12 3.5Z" />
          <Path d="M2.5 15c1.6 1.4 3.8 1.4 5.4 0 1.6-1.4 3.8-1.4 5.4 0 1.6 1.4 3.8 1.4 5.4 0 1.1-1 2.1-1.2 2.8-.8" />
          <Path d="M2.5 19.5c1.6 1.4 3.8 1.4 5.4 0 1.6-1.4 3.8-1.4 5.4 0 1.6 1.4 3.8 1.4 5.4 0 1.1-1 2.1-1.2 2.8-.8" />
        </>
      )}
      {category === 'pothole_manhole' && (
        <>
          <Path d="M7.5 3.5 3.5 20.5M16.5 3.5l4 17" />
          <Ellipse cx={12} cy={14.5} rx={4.2} ry={2.6} />
          <Path d="M12 4.5v3.5" />
        </>
      )}
      {category === 'unsafe_footbridge' && (
        <>
          <Circle cx={12.5} cy={4.5} r={1.8} />
          <Path d="M9.5 11.5 11.5 8h2l2 3.5" />
          <Path d="m10.5 16.5 1.5-4.5 2 4.5" />
          <Path d="M3.5 20h3M10.5 20h3M17.5 20h3" />
        </>
      )}
    </Svg>
  );
}

export default function MapScreen() {
  // liveHazards = real hazards from backend API / Realtime; displayed hazards depend on Main vs Test mode
  const [liveHazards, setLiveHazards] = useState<HazardRecord[]>([]);
  const [appMode, setAppMode] = useState<'main' | 'test'>('main');
  const demoMode = appMode === 'test';
  const [locale, setLocale] = useState<Language>('en');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [searchDropdownOpen, setSearchDropdownOpen] = useState<boolean>(false);
  const [filterModalOpen, setFilterModalOpen] = useState<boolean>(false);
  const [hazardFilters, setHazardFilters] = useState<HazardFilterState>(
    DEFAULT_HAZARD_FILTERS,
  );
  const [showDangerRings, setShowDangerRings] = useState<boolean>(false);
  const [layerToast, setLayerToast] = useState<string | null>(null);
  const [layersModalOpen, setLayersModalOpen] = useState<boolean>(false);
  const [alertsSheetOpen, setAlertsSheetOpen] = useState<boolean>(false);
  const [viewMode, setViewMode] = useState<ViewMode>('all');
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [highContrastMap, setHighContrastMap] = useState<boolean>(false);
  const [isNighttime, setIsNighttime] = useState<boolean>(() =>
    isDeviceNightHours(),
  );
  const [selectedHazardId, setSelectedHazardId] = useState<string | null>(null);
  const [detailsHazardId, setDetailsHazardId] = useState<string | null>(null);
  const [reportModalVisible, setReportModalVisible] = useState<boolean>(false);
  const [fullReportVisible, setFullReportVisible] = useState<boolean>(false);
  const [fullReportDraft, setFullReportDraft] =
    useState<FullReportDraft | null>(null);
  const [tappedLocation, setTappedLocation] =
    useState<TappedLocationState | null>(null);
  const [hasCenteredRealGps, setHasCenteredRealGps] = useState<boolean>(false);
  const [hasRealGpsFix, setHasRealGpsFix] = useState<boolean>(false);

  // Merge Shonir Akhra + Dhaka dummy hazards ONLY in Test Mode; Main Mode is 100% real data
  const hazards = useMemo(() => {
    if (appMode === 'main') {
      return liveHazards;
    }
    const existingIds = new Set(liveHazards.map((d) => d.id));
    return [
      ...liveHazards,
      ...DHAKA_SEED_HAZARDS.filter((s) => !existingIds.has(s.id)),
    ];
  }, [appMode, liveHazards]);

  const setHazards = setLiveHazards;

  // Auth & Citizen Reputation State (FR-04 backend-synced device trust)
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState<boolean>(false);
  const [profileModalOpen, setProfileModalOpen] = useState<boolean>(false);
  const [userReportsCount, setUserReportsCount] = useState<number>(0);
  const [deviceTrust, setDeviceTrust] = useState<DeviceTrustProfile>({
    trust_score: 10,
    is_trusted: false,
    spam_strikes: 0,
  });
  const [driverBypassDismissed, setDriverBypassDismissed] =
    useState<boolean>(false);
  const [dialogConfig, setDialogConfig] = useState<AppDialogConfig | null>(null);

  // Multi-Route Risk Scoring & Live Toggle State
  const [routeOptions, setRouteOptions] = useState<SafeRouteOption[]>([]);
  const [selectedRouteId, setSelectedRouteId] = useState<string>('safest');
  const [routeTargetLabel, setRouteTargetLabel] = useState<string>('');
  const [routeDestination, setRouteDestination] = useState<{
    latitude: number;
    longitude: number;
  } | null>(null);
  const [corridorHazardCount, setCorridorHazardCount] = useState<number>(0);
  const [routeLoading, setRouteLoading] = useState<boolean>(false);

  // Live Turn-by-Turn Navigation State
  const [isNavigating, setIsNavigating] = useState<boolean>(false);
  const isNavigatingRef = useRef<boolean>(false);
  const [navVoiceMuted, setNavVoiceMuted] = useState<boolean>(false);
  const [navPannedAway, setNavPannedAway] = useState<boolean>(false);
  const lastSpokenNavKeyRef = useRef<string>('');
  const lastAutoRerouteAtRef = useRef<number>(0);

  // Proximity Geofencing & Live Location State
  const [userLocation, setUserLocation] = useState(DHAKA_CENTER);
  const [userHeading, setUserHeading] = useState<number | null>(null);
  const userHeadingRef = useRef<number | null>(null);
  const [gpsAccuracyMeters, setGpsAccuracyMeters] = useState<number | null>(
    null,
  );
  const [gpsBannerDismissed, setGpsBannerDismissed] = useState<boolean>(false);
  const [proximityAlert, setProximityAlert] =
    useState<ProximityAlertState | null>(null);
  const [failedThumbIds, setFailedThumbIds] = useState<Record<string, boolean>>(
    {},
  );

  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [mapCenter, setMapCenter] = useState(DHAKA_CENTER);
  const [webViewReady, setWebViewReady] = useState<boolean>(false);
  const webViewRef = useRef<WebView>(null);
  const layerToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastNotifiedHazardRef = useRef<string | null>(null);
  const dismissedProximityIdsRef = useRef<Set<string>>(new Set());
  const lastGoodGpsRef = useRef<{
    latitude: number;
    longitude: number;
    accuracy: number;
  } | null>(null);
  const pendingGpsMoveRef = useRef<{
    latitude: number;
    longitude: number;
  } | null>(null);

  const theme = isNighttime ? DARK_THEME : LIGHT_THEME;
  const copy = UI_COPY[locale];
  const t = TRANSLATIONS[locale];

  const isUserTrusted = Boolean(
    deviceTrust.is_trusted ||
      deviceTrust.trust_score >= 50 ||
      (currentUser && (currentUser.is_trusted || currentUser.trust_score >= 50)),
  );
  const userTrustWeight = isUserTrusted ? 2 : 1;

  const refreshDeviceTrust = useCallback(async () => {
    const trust = await fetchDeviceTrust();
    setDeviceTrust(trust);
  }, []);

  const loadHazards = useCallback(async () => {
    try {
      const data = await fetchHazards();
      if (Array.isArray(data)) {
        setLiveHazards(data);
      }
    } catch {
      // Keep existing liveHazards on transient network error
    }
  }, []);

  useEffect(() => {
    loadHazards();
    refreshDeviceTrust();
  }, [loadHazards, refreshDeviceTrust]);

  // Architecture Section 2.2: Live Supabase Realtime WebSocket sync (INSERT & UPDATE)
  useEffect(() => {
    const unsubscribe = subscribeToHazardChanges((eventType, incoming) => {
      setHazards((prev) => {
        const exists = prev.some((h) => h.id === incoming.id);
        if (eventType === 'INSERT') {
          if (exists) {
            return prev.map((h) =>
              h.id === incoming.id ? { ...h, ...incoming } : h,
            );
          }
          return [incoming, ...prev];
        }
        if (exists) {
          return prev.map((h) =>
            h.id === incoming.id ? { ...h, ...incoming } : h,
          );
        }
        return [incoming, ...prev];
      });
    });

    return () => {
      unsubscribe();
    };
  }, []);

  // Configure Android local notification channel
  useEffect(() => {
    if (Platform.OS === 'android') {
      Notifications.setNotificationChannelAsync('hazard-proximity', {
        name: 'Proximity Hazard Alerts',
        importance: Notifications.AndroidImportance.HIGH,
        vibrationPattern: [0, 250, 150, 250],
        lightColor: '#EF4444',
      }).catch(() => {});
    }
  }, []);

  const sendProximityLocalNotification = useCallback(
    async (hazard: HazardRecord, distanceMeters: number) => {
      try {
        const perm = await Notifications.getPermissionsAsync();
        let granted = perm.granted;
        if (!granted) {
          const req = await Notifications.requestPermissionsAsync();
          granted = req.granted;
        }
        if (!granted) return;

        const meta = CATEGORY_META[hazard.category];
        const place = hazard.landmark_context || meta?.name || 'Dhaka street';
        await Notifications.scheduleNotificationAsync({
          content: {
            title:
              locale === 'bn'
                ? `⚠️ সামনেই উচ্চ ঝুঁকি (${distanceMeters} মিটার)!`
                : `⚠️ High-Risk Hazard ${distanceMeters}m ahead!`,
            body: `${meta?.name || hazard.category} · ${place}`,
            sound: true,
          },
          trigger: null,
        });
      } catch {
        // Ignore notification runtime restrictions; in-app banner still displays
      }
    },
    [locale],
  );

  const speakProximityWarning = useCallback(
    (hazard: HazardRecord, distanceMeters: number, isNightPriority: boolean) => {
      try {
        Speech.stop();
        if (locale === 'bn') {
          const bnDist = distanceMeters <= 100 ? '১০০' : String(distanceMeters);
          const bnPrefix = isNightPriority
            ? 'রাতের জরুরি সতর্কতা! '
            : '';
          Speech.speak(
            `${bnPrefix}সাবধান! সামনে ${bnDist} মিটার দূরে ঝুঁকি আছে`,
            {
              language: 'bn-BD',
              rate: 0.95,
              pitch: 1.0,
            },
          );
        } else {
          const meta = CATEGORY_META[hazard.category];
          const nightTag = isNightPriority ? 'Night priority alert. ' : '';
          Speech.speak(
            `${nightTag}Caution! ${meta?.name || 'High-risk hazard'} ${distanceMeters} meters ahead.`,
            {
              language: 'en-US',
              rate: 0.98,
              pitch: 1.0,
            },
          );
        }
      } catch {
        // Ignore TTS engine errors on unsupported devices
      }
    },
    [locale],
  );

  const evaluateProximityGeofence = useCallback(
    (
      lat: number,
      lng: number,
      hazardList: HazardRecord[],
      forceNotify = false,
    ): ProximityAlertState | null => {
      const nightWindowActive = isNighttime || isDeviceNightHours();

      const candidateHazards = hazardList.filter((h) => {
        if (h.status === 'resolved' || h.status === 'expired') return false;
        const isAlertableSeverity =
          h.severity === 'Critical' ||
          (h.severity as string) === 'High' ||
          h.severity === 'Medium';
        const isNightCategory =
          nightWindowActive &&
          (h.category === 'unlit_alley' || h.category === 'unsafe_footbridge');
        return isAlertableSeverity || isNightCategory;
      });

      let chosen: HazardRecord | null = null;
      let chosenDist = Number.POSITIVE_INFINITY;
      let chosenIsNightPriority = false;
      let bestScore = Number.POSITIVE_INFINITY;

      const currentHeading = userHeadingRef.current;

      for (const h of candidateHazards) {
        const d = computeDistanceMeters(lat, lng, h.latitude, h.longitude);
        if (d > PROXIMITY_RADIUS_METERS) continue;

        // If the user is actively moving with a known heading, ignore hazards BEHIND them
        if (!forceNotify && currentHeading !== null && d > 18) {
          const bearingToHazard = computeBearingDegrees(
            lat,
            lng,
            h.latitude,
            h.longitude,
          );
          if (smallestAngleDiff(currentHeading, bearingToHazard) > 100) {
            continue;
          }
        }

        const isNightPriority =
          nightWindowActive &&
          (h.category === 'unlit_alley' || h.category === 'unsafe_footbridge');
        const isHighSev =
          h.severity === 'Critical' || (h.severity as string) === 'High';
        // Prioritize Critical & night-priority hazards when multiple fall inside 100m
        const priorityScore =
          d - (isNightPriority ? 40 : 0) - (isHighSev ? 25 : 0);

        if (priorityScore < bestScore) {
          bestScore = priorityScore;
          chosen = h;
          chosenDist = d;
          chosenIsNightPriority = isNightPriority;
        }
      }

      if (chosen && chosenDist <= PROXIMITY_RADIUS_METERS) {
        if (!forceNotify && dismissedProximityIdsRef.current.has(chosen.id)) {
          return null;
        }
        const distRounded = Math.max(10, Math.min(PROXIMITY_RADIUS_METERS, chosenDist));
        const alertObj: ProximityAlertState = {
          hazard: chosen,
          distanceMeters: distRounded,
          isNightPriority: chosenIsNightPriority,
        };
        setProximityAlert(alertObj);

        if (forceNotify || lastNotifiedHazardRef.current !== chosen.id) {
          lastNotifiedHazardRef.current = chosen.id;
          sendProximityLocalNotification(chosen, distRounded);
          speakProximityWarning(chosen, distRounded, chosenIsNightPriority);
        }
        return alertObj;
      }

      return null;
    },
    [isNighttime, sendProximityLocalNotification, speakProximityWarning],
  );

  // Real-time GPS tracking with watchPositionAsync + Android OEM watchdog polling fallback
  useEffect(() => {
    let sub: Location.LocationSubscription | null = null;
    let mounted = true;
    let watchdogTimer: ReturnType<typeof setInterval> | null = null;
    let lastWatchTickAt = 0;
    let isPolling = false;
    let permissionGranted = false;

    const applyLiveLocation = (
      loc: Location.LocationObject,
      fromWatch: boolean,
    ) => {
      if (!mounted || !loc?.coords) return;
      if (fromWatch) {
        lastWatchTickAt = Date.now();
      }

      const nextCoords = {
        latitude: loc.coords.latitude,
        longitude: loc.coords.longitude,
      };
      const acc =
        typeof loc.coords.accuracy === 'number' ? loc.coords.accuracy : 25;
      const speed =
        typeof loc.coords.speed === 'number' && loc.coords.speed >= 0
          ? loc.coords.speed
          : 0;

      if (typeof loc.coords.accuracy === 'number') {
        setGpsAccuracyMeters(loc.coords.accuracy);
        if (loc.coords.accuracy <= 120) {
          setGpsBannerDismissed(false);
        }
      }

      const prev = lastGoodGpsRef.current;
      let computedHeading: number | null = userHeadingRef.current;
      if (prev) {
        const jumpMeters = computeDistanceMeters(
          prev.latitude,
          prev.longitude,
          nextCoords.latitude,
          nextCoords.longitude,
        );
        // Only drop extreme cell-tower spikes (>120m accuracy) when we already have a crisp fix
        if (acc > 120 && prev.accuracy <= 35) {
          return;
        }
        // Very light anti-jitter: 1.5m when navigating/moving, 3m when standing still
        const minMoveMeters =
          isNavigatingRef.current || speed >= 0.4 ? 1.5 : 3;
        if (jumpMeters < minMoveMeters) {
          return;
        }
        if (
          speed >= 0.8 &&
          typeof loc.coords.heading === 'number' &&
          loc.coords.heading >= 0 &&
          loc.coords.heading <= 360
        ) {
          computedHeading = Math.round(loc.coords.heading);
        } else if (jumpMeters >= 8 && computedHeading === null) {
          computedHeading = Math.round(
            computeBearingDegrees(
              prev.latitude,
              prev.longitude,
              nextCoords.latitude,
              nextCoords.longitude,
            ),
          );
        }
      }

      pendingGpsMoveRef.current = null;
      lastGoodGpsRef.current = { ...nextCoords, accuracy: acc };
      if (computedHeading !== null) {
        userHeadingRef.current = computedHeading;
        setUserHeading(computedHeading);
      }
      setUserLocation(nextCoords);
      setHasRealGpsFix(true);
      const headingArg =
        computedHeading !== null ? String(computedHeading) : 'null';
      webViewRef.current?.injectJavaScript(
        `window.updateUserLocation && window.updateUserLocation(${nextCoords.latitude}, ${nextCoords.longitude}, ${headingArg}); true;`,
      );
    };

    const pollOnce = async () => {
      if (!mounted || !permissionGranted || isPolling) return;
      if (AppState.currentState !== 'active') return;
      isPolling = true;
      try {
        const pos = await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.High,
        });
        applyLiveLocation(pos, false);
      } catch {
        // Transient GPS timeout; next tick will retry
      } finally {
        isPolling = false;
      }
    };

    const startWatcher = async () => {
      try {
        sub?.remove();
        sub = null;
        sub = await Location.watchPositionAsync(
          {
            accuracy: Location.Accuracy.Highest,
            distanceInterval: 0,
            timeInterval: 1500,
          },
          (loc) => applyLiveLocation(loc, true),
        );
      } catch {
        // Watchdog polling below will still keep location live
      }
    };

    (async () => {
      try {
        const perm = await Location.requestForegroundPermissionsAsync();
        if (!perm.granted || !mounted) return;
        permissionGranted = true;

        // 1. Register continuous watchPositionAsync IMMEDIATELY (never block behind getCurrentPositionAsync)
        startWatcher();

        // 2. Fire fast initial fixes in parallel so the map snaps right away
        Location.getLastKnownPositionAsync()
          .then((lastKnown) => {
            if (!mounted || !lastKnown?.coords) return;
            const lkCoords = {
              latitude: lastKnown.coords.latitude,
              longitude: lastKnown.coords.longitude,
            };
            setUserLocation((prev) =>
              lastGoodGpsRef.current ? prev : lkCoords,
            );
            setMapCenter((prev) => (lastGoodGpsRef.current ? prev : lkCoords));
            setHasRealGpsFix(true);
          })
          .catch(() => {});

        pollOnce();

        // 3. Android OEM watchdog: if watchPositionAsync hasn't fired in >3s, actively poll every 2.5s
        watchdogTimer = setInterval(() => {
          if (!mounted || AppState.currentState !== 'active') return;
          if (Date.now() - lastWatchTickAt > 3000) {
            pollOnce();
          }
        }, 2500);
      } catch {
        // Fallback to DHAKA_CENTER if location services unavailable
      }
    })();

    const appStateSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active' && permissionGranted && mounted) {
        startWatcher();
        pollOnce();
      }
    });

    return () => {
      mounted = false;
      sub?.remove();
      appStateSub.remove();
      if (watchdogTimer) clearInterval(watchdogTimer);
    };
  }, []);

  // Live compass heading (magnetometer) so user sees which direction they are facing even while standing still (Google Maps style)
  useEffect(() => {
    let mounted = true;
    let headingSub: Location.LocationSubscription | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let lastSentDeg: number | null = null;
    let lastSentAt = 0;

    const attachHeading = async () => {
      try {
        const perm = await Location.getForegroundPermissionsAsync();
        if (!perm.granted) {
          if (mounted) {
            retryTimer = setTimeout(attachHeading, 1500);
          }
          return;
        }
        if (!mounted) return;
        headingSub = await Location.watchHeadingAsync((h) => {
          if (!mounted) return;
          const raw =
            typeof h.trueHeading === 'number' && h.trueHeading >= 0
              ? h.trueHeading
              : typeof h.magHeading === 'number' && h.magHeading >= 0
                ? h.magHeading
                : null;
          if (raw === null) return;
          const deg = Math.round(raw) % 360;
          const now = Date.now();
          if (
            lastSentDeg !== null &&
            smallestAngleDiff(deg, lastSentDeg) < 4 &&
            now - lastSentAt < 250
          ) {
            return;
          }
          if (now - lastSentAt < 85) return;
          lastSentDeg = deg;
          lastSentAt = now;
          userHeadingRef.current = deg;
          webViewRef.current?.injectJavaScript(
            `window.updateUserHeading && window.updateUserHeading(${deg}); true;`,
          );
        });
      } catch {
        // Compass sensor not available on device
      }
    };

    retryTimer = setTimeout(attachHeading, 600);

    return () => {
      mounted = false;
      if (retryTimer) clearTimeout(retryTimer);
      headingSub?.remove();
    };
  }, []);

  // Once WebView is ready and we have a real GPS fix, center map smoothly on the user's real location
  useEffect(() => {
    if (!webViewReady || !hasRealGpsFix || hasCenteredRealGps || !webViewRef.current) {
      return;
    }
    setHasCenteredRealGps(true);
    webViewRef.current.injectJavaScript(
      `window.focusUserLocation && window.focusUserLocation(${userLocation.latitude}, ${userLocation.longitude}, 15); true;`,
    );
  }, [webViewReady, hasRealGpsFix, hasCenteredRealGps, userLocation]);

  // Re-evaluate proximity whenever userLocation or active hazards change
  useEffect(() => {
    evaluateProximityGeofence(
      userLocation.latitude,
      userLocation.longitude,
      hazards,
      false,
    );
  }, [userLocation, hazards, evaluateProximityGeofence]);

  const handleTriggerProximityCheck = useCallback(() => {
    const directHit = evaluateProximityGeofence(
      userLocation.latitude,
      userLocation.longitude,
      hazards,
      true,
    );
    if (directHit) {
      webViewRef.current?.injectJavaScript(
        `window.focusHazard && window.focusHazard(${directHit.hazard.latitude}, ${directHit.hazard.longitude}); true;`,
      );
      return;
    }

    // For live classroom/demo presentation when GPS is >100m from qualifying pins:
    // simulate user position ~85m ahead of the nearest active High/Critical or night-priority hazard
    const nightWindowActive = isNighttime || isDeviceNightHours();
    const eligibleHazards = hazards.filter((h) => {
      if (h.status === 'resolved' || h.status === 'expired') return false;
      const isHigh =
        h.severity === 'Critical' || (h.severity as string) === 'High';
      const isNightCat =
        nightWindowActive &&
        (h.category === 'unlit_alley' || h.category === 'unsafe_footbridge');
      return isHigh || isNightCat;
    });
    if (eligibleHazards.length === 0) return;

    const target = [...eligibleHazards].sort((a, b) => {
      const aNight =
        nightWindowActive &&
        (a.category === 'unlit_alley' || a.category === 'unsafe_footbridge')
          ? -350
          : 0;
      const bNight =
        nightWindowActive &&
        (b.category === 'unlit_alley' || b.category === 'unsafe_footbridge')
          ? -350
          : 0;
      const distA =
        computeDistanceMeters(
          mapCenter.latitude,
          mapCenter.longitude,
          a.latitude,
          a.longitude,
        ) + aNight;
      const distB =
        computeDistanceMeters(
          mapCenter.latitude,
          mapCenter.longitude,
          b.latitude,
          b.longitude,
        ) + bNight;
      return distA - distB;
    })[0];

    // ~0.00076 degrees latitude is ~85 meters Haversine (inside 100m geofence)
    const simLat = Number((target.latitude - 0.00076).toFixed(6));
    const simLng = target.longitude;
    setUserLocation({ latitude: simLat, longitude: simLng });
    webViewRef.current?.injectJavaScript(
      `window.updateUserLocation && window.updateUserLocation(${simLat}, ${simLng}); window.focusHazard && window.focusHazard(${target.latitude}, ${target.longitude}); true;`,
    );
    evaluateProximityGeofence(simLat, simLng, hazards, true);
  }, [userLocation, mapCenter, hazards, isNighttime, evaluateProximityGeofence]);

  const clearSafeRoute = useCallback(() => {
    setIsNavigating(false);
    isNavigatingRef.current = false;
    setNavPannedAway(false);
    lastSpokenNavKeyRef.current = '';
    Speech.stop();
    setRouteOptions([]);
    setRouteTargetLabel('');
    setRouteDestination(null);
    setCorridorHazardCount(0);
    webViewRef.current?.injectJavaScript(
      'window.stopNavigationCamera && window.stopNavigationCamera(); window.clearSafeRoute && window.clearSafeRoute(); true;',
    );
  }, []);

  const clearTappedPinOnMap = useCallback(() => {
    setTappedLocation(null);
    clearSafeRoute();
    webViewRef.current?.injectJavaScript(
      'window.clearTappedPin && window.clearTappedPin(); true;',
    );
  }, [clearSafeRoute]);

  const syncRoutesToWebView = useCallback(
    (
      options: SafeRouteOption[],
      activeId: string,
      shouldFitBounds: boolean,
    ) => {
      if (!webViewRef.current) return;
      if (options.length === 0) {
        webViewRef.current.injectJavaScript(
          'window.clearSafeRoute && window.clearSafeRoute(); true;',
        );
        return;
      }
      const payload = JSON.stringify(options);
      const idJson = JSON.stringify(activeId);
      webViewRef.current.injectJavaScript(
        `window.renderRouteOptions && window.renderRouteOptions(${payload}, ${idJson}, ${shouldFitBounds}); true;`,
      );
    },
    [],
  );

  const handleSelectRouteOption = useCallback(
    (optionId: string) => {
      setSelectedRouteId(optionId);
      syncRoutesToWebView(routeOptions, optionId, false);
    },
    [routeOptions, syncRoutesToWebView],
  );

  const handleFindSafeRoute = useCallback(
    async (destLat: number, destLng: number, targetLabel: string) => {
      setRouteLoading(true);
      const startLat = userLocation.latitude;
      const startLng = userLocation.longitude;

      const corridor = findNearbyCorridorHazards(
        startLat,
        startLng,
        destLat,
        destLng,
        hazards,
      );

      try {
        const travelMode: 'walk' | 'drive' =
          viewMode === 'driver_biker' ? 'drive' : 'walk';
        const fetchedOptions = await fetchSafeRoutes(
          startLat,
          startLng,
          destLat,
          destLng,
          hazards,
          travelMode,
        );

        const defaultId =
          fetchedOptions.find((o) => o.id === 'safest')?.id ||
          fetchedOptions[0]?.id ||
          'safest';

        setCorridorHazardCount(corridor.length);
        setRouteTargetLabel(targetLabel);
        setRouteDestination({ latitude: destLat, longitude: destLng });
        setRouteOptions(fetchedOptions);
        setSelectedRouteId(defaultId);
        setSelectedHazardId(null);

        syncRoutesToWebView(fetchedOptions, defaultId, !isNavigatingRef.current);
      } finally {
        setRouteLoading(false);
      }
    },
    [userLocation, hazards, viewMode, syncRoutesToWebView],
  );

  const handleAuthSuccess = useCallback(
    (user: AuthUser) => {
      if (user.id.startsWith('guest_')) {
        const guestScore = Math.max(deviceTrust.trust_score, user.trust_score);
        setCurrentUser({
          ...user,
          display_name: 'Guest Citizen',
          trust_score: guestScore,
          is_trusted: deviceTrust.is_trusted || guestScore >= 50,
        });
        return;
      }
      const lowerEmail = user.email.toLowerCase();
      const autoGuardian =
        lowerEmail.includes('guardian') ||
        lowerEmail.includes('trusted') ||
        lowerEmail.includes('admin');
      const initialScore = autoGuardian
        ? Math.max(user.trust_score, 68)
        : Math.max(user.trust_score, deviceTrust.trust_score);
      setCurrentUser({
        ...user,
        trust_score: initialScore,
        is_trusted: autoGuardian || user.is_trusted || initialScore >= 50,
      });
    },
    [deviceTrust],
  );

  const handleSubmitHazard = useCallback(
    async (payload: QuickReportHazardPayload) => {
      const reporterId = currentUser?.id ?? undefined;
      const attachedImage = payload.imageUri ?? undefined;

      let createdRecord: HazardRecord;
      try {
        createdRecord = await createHazard({
          category: payload.category,
          severity: payload.severity,
          latitude: payload.latitude,
          longitude: payload.longitude,
          landmark_context: payload.landmark_context,
          sub_tag: payload.sub_tag,
          image_url: attachedImage,
          reported_by: reporterId,
        });
        createdRecord = {
          ...createdRecord,
          image_url: createdRecord.image_url ?? attachedImage ?? null,
          reported_by: createdRecord.reported_by ?? reporterId ?? null,
        };
      } catch {
        createdRecord = {
          id: `local-${Date.now()}`,
          category: payload.category,
          severity: payload.severity ?? 'Medium',
          latitude: payload.latitude,
          longitude: payload.longitude,
          landmark_context: payload.landmark_context,
          sub_tag: payload.sub_tag,
          image_url: attachedImage ?? null,
          reported_by: reporterId ?? null,
          confirmations: userTrustWeight,
          status: 'active',
          created_at: new Date().toISOString(),
        };
      }

      if (currentUser) {
        setUserReportsCount((c) => c + 1);
        setCurrentUser((prev) => {
          if (!prev) return prev;
          const nextScore = Math.min(100, prev.trust_score + 10);
          return {
            ...prev,
            trust_score: nextScore,
            is_trusted: prev.is_trusted || nextScore >= 50,
          };
        });
      }

      setHazards((prev) => [createdRecord, ...prev]);
      clearTappedPinOnMap();
      setSelectedHazardId(createdRecord.id);
      setReportModalVisible(false);
      refreshDeviceTrust();
      const queuedOffline = createdRecord.id.startsWith('offline-');
      setDialogConfig({
        tone: queuedOffline ? 'info' : 'success',
        title: queuedOffline
          ? locale === 'bn'
            ? 'অফলাইনে সংরক্ষিত হয়েছে'
            : 'Saved Offline'
          : locale === 'bn'
            ? 'রিপোর্ট জমা হয়েছে'
            : 'Hazard Reported',
        message: queuedOffline
          ? locale === 'bn'
            ? 'ইন্টারনেট ফিরে এলে আপনার রিপোর্ট স্বয়ংক্রিয়ভাবে সিঙ্ক হবে।'
            : 'No connection detected. Your report is queued locally and will auto-sync when online.'
          : locale === 'bn'
            ? 'ধন্যবাদ! আপনার ঝুঁকির রিপোর্ট ম্যাপে যুক্ত হয়েছে।'
            : 'Thank you! Your hazard report is now visible on the Dhaka safety map.',
        actions: [
          { label: locale === 'bn' ? 'ঠিক আছে' : 'Got it', variant: 'primary' },
        ],
      });
    },
    [currentUser, userTrustWeight, clearTappedPinOnMap, locale],
  );

  const handleConfirmHazard = useCallback(
    async (hazard: HazardRecord) => {
      const distMeters = computeDistanceMeters(
        userLocation.latitude,
        userLocation.longitude,
        hazard.latitude,
        hazard.longitude,
      );
      if (!demoMode && distMeters > 150) {
        setDialogConfig({
          tone: 'warning',
          title:
            locale === 'bn' ? '১৫০ মিটারের মধ্যে থাকুন' : '150m Proximity Required',
          message:
            locale === 'bn'
              ? `ভোট দিতে ঝুঁকির ১৫০ মিটারের মধ্যে থাকতে হবে (বর্তমানে ${distMeters}মি দূরে)। দূর থেকে টেস্ট করতে TEST মোড চালু করুন।`
              : `You must be within 150m of this hazard to vote (currently ${distMeters}m away). Switch to TEST mode for remote demo.`,
          actions: [{ label: locale === 'bn' ? 'বুঝেছি' : 'OK', variant: 'primary' }],
        });
        return;
      }

      setConfirmingId(hazard.id);
      const currentCount =
        hazard.confirmations ?? (hazard.status === 'crowd_verified' ? 3 : 1);
      try {
        const updated = await confirmHazard(hazard.id, {
          trustWeight: userTrustWeight,
          userLat: userLocation.latitude,
          userLng: userLocation.longitude,
          demoBypass: demoMode,
        });
        const nextCount =
          updated.confirmations ?? currentCount + userTrustWeight;
        const nextStatus =
          nextCount >= 3 ? 'crowd_verified' : (updated.status ?? hazard.status);
        setHazards((prev) =>
          prev.map((h) =>
            h.id === hazard.id
              ? {
                  ...h,
                  ...updated,
                  image_url: updated.image_url ?? h.image_url,
                  confirmations: nextCount,
                  status: nextStatus,
                }
              : h,
          ),
        );
        if (currentUser) {
          setCurrentUser((prev) => {
            if (!prev) return prev;
            const nextScore = Math.min(100, prev.trust_score + 4);
            return {
              ...prev,
              trust_score: nextScore,
              is_trusted: prev.is_trusted || nextScore >= 50,
            };
          });
        }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : '';
        if (
          errMsg.toLowerCase().includes('150m') ||
          errMsg.toLowerCase().includes('already voted') ||
          errMsg.toLowerCase().includes('demo mode')
        ) {
          setDialogConfig({
            tone: 'warning',
            title: locale === 'bn' ? 'ভোট সীমাবদ্ধ' : 'Vote Restricted',
            message: errMsg,
            actions: [{ label: locale === 'bn' ? 'ঠিক আছে' : 'OK', variant: 'primary' }],
          });
          return;
        }
        const nextCount = currentCount + userTrustWeight;
        const nextStatus = nextCount >= 3 ? 'crowd_verified' : hazard.status;
        setHazards((prev) =>
          prev.map((h) =>
            h.id === hazard.id
              ? { ...h, confirmations: nextCount, status: nextStatus }
              : h,
          ),
        );
      } finally {
        refreshDeviceTrust();
        setConfirmingId(null);
      }
    },
    [userTrustWeight, currentUser, userLocation, demoMode, locale, refreshDeviceTrust],
  );

  const handleResolveHazard = useCallback(
    async (hazard: HazardRecord) => {
      const distMeters = computeDistanceMeters(
        userLocation.latitude,
        userLocation.longitude,
        hazard.latitude,
        hazard.longitude,
      );
      if (!demoMode && distMeters > 150) {
        setDialogConfig({
          tone: 'warning',
          title:
            locale === 'bn' ? '১৫০ মিটারের মধ্যে থাকুন' : '150m Proximity Required',
          message:
            locale === 'bn'
              ? `সমাধান নিশ্চিত করতে ঝুঁকির ১৫০ মিটারের মধ্যে থাকতে হবে (বর্তমানে ${distMeters}মি দূরে)। TEST মোড চালু করুন।`
              : `You must be within 150m of this hazard to mark cleared (currently ${distMeters}m away). Switch to TEST mode for remote demo.`,
          actions: [{ label: locale === 'bn' ? 'বুঝেছি' : 'OK', variant: 'primary' }],
        });
        return;
      }

      setResolvingId(hazard.id);
      const currentResolved = hazard.resolved_count ?? 0;
      try {
        const updated = await resolveHazard(hazard.id, {
          trustWeight: userTrustWeight,
          userLat: userLocation.latitude,
          userLng: userLocation.longitude,
          demoBypass: demoMode,
        });
        const nextResolved =
          updated.resolved_count ?? currentResolved + userTrustWeight;
        const nextStatus =
          updated.status === 'resolved' || nextResolved >= 3
            ? 'resolved'
            : hazard.status;
        setHazards((prev) =>
          prev.map((h) =>
            h.id === hazard.id
              ? {
                  ...h,
                  ...updated,
                  image_url: updated.image_url ?? h.image_url,
                  resolved_count: nextResolved,
                  status: nextStatus,
                }
              : h,
          ),
        );
        if (nextStatus === 'resolved') {
          setSelectedHazardId(null);
        }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : '';
        if (
          errMsg.toLowerCase().includes('150m') ||
          errMsg.toLowerCase().includes('already voted') ||
          errMsg.toLowerCase().includes('demo mode')
        ) {
          setDialogConfig({
            tone: 'warning',
            title: locale === 'bn' ? 'ভোট সীমাবদ্ধ' : 'Vote Restricted',
            message: errMsg,
            actions: [{ label: locale === 'bn' ? 'ঠিক আছে' : 'OK', variant: 'primary' }],
          });
          return;
        }
        const nextResolved = currentResolved + userTrustWeight;
        const nextStatus = nextResolved >= 3 ? 'resolved' : hazard.status;
        setHazards((prev) =>
          prev.map((h) =>
            h.id === hazard.id
              ? { ...h, resolved_count: nextResolved, status: nextStatus }
              : h,
          ),
        );
        if (nextStatus === 'resolved') {
          setSelectedHazardId(null);
        }
      } finally {
        refreshDeviceTrust();
        setResolvingId(null);
      }
    },
    [userTrustWeight, userLocation, demoMode, locale, refreshDeviceTrust],
  );

  const handleToggleDangerRings = useCallback(() => {
    setShowDangerRings((prev) => {
      const next = !prev;
      const toastMsg =
        locale === 'bn'
          ? next
            ? 'বিপদসীমা রিং (২৫০ মি): চালু'
            : 'বিপদসীমা রিং: বন্ধ'
          : next
            ? 'Danger Radius Rings (250m): ON'
            : 'Danger Radius Rings: OFF';
      setLayerToast(toastMsg);
      if (layerToastTimerRef.current) {
        clearTimeout(layerToastTimerRef.current);
      }
      layerToastTimerRef.current = setTimeout(() => {
        setLayerToast(null);
      }, 2400);
      return next;
    });
  }, [locale]);

  const hasActiveModalFilters =
    hazardFilters.severity !== 'all' ||
    hazardFilters.verifiedOnly ||
    hazardFilters.maxDistanceKm !== null ||
    (hazardFilters.trust && hazardFilters.trust !== 'all') ||
    (hazardFilters.status && hazardFilters.status !== 'all');

  const filteredHazards = useMemo(() => {
    const statusFilter = hazardFilters.status ?? 'all';
    let list =
      statusFilter === 'all' || statusFilter === 'active'
        ? hazards.filter(
            (h) => h.status !== 'resolved' && h.status !== 'expired',
          )
        : hazards.filter((h) => h.status === statusFilter);

    if (viewMode === 'pedestrian_night') {
      list = list.filter(
        (h) =>
          h.category === 'unlit_alley' ||
          h.category === 'unsafe_footbridge' ||
          h.category === 'extortion_spot',
      );
    } else if (viewMode === 'driver_biker') {
      list = list
        .filter(
          (h) =>
            h.category === 'pothole_manhole' ||
            h.category === 'waterlogging' ||
            h.category === 'extortion_spot',
        )
        .sort((a, b) => {
          const aExt = a.category === 'extortion_spot' ? 0 : 1;
          const bExt = b.category === 'extortion_spot' ? 0 : 1;
          return aExt - bExt;
        });
    }

    if (categoryFilter !== 'all') {
      list = list.filter((h) => h.category === categoryFilter);
    }

    if (hazardFilters.severity === 'high') {
      list = list.filter((h) => h.severity === 'Critical');
    } else if (hazardFilters.severity === 'medium') {
      list = list.filter((h) => h.severity === 'Medium');
    } else if (hazardFilters.severity === 'low') {
      list = list.filter((h) => h.severity === 'Low');
    }

    if (hazardFilters.trust === 'reported') {
      list = list.filter(
        (h) =>
          h.status !== 'crowd_verified' &&
          h.status !== 'verified' &&
          (h.confirmations ?? 0) < 3,
      );
    } else if (hazardFilters.trust === 'verified') {
      list = list.filter(
        (h) => h.status === 'verified' || (h.confirmations ?? 0) >= 5,
      );
    } else if (
      hazardFilters.verifiedOnly ||
      hazardFilters.trust === 'crowd_verified'
    ) {
      list = list.filter(
        (h) =>
          h.status === 'crowd_verified' ||
          h.status === 'verified' ||
          (h.confirmations ?? 0) >= 3,
      );
    }

    if (hazardFilters.maxDistanceKm !== null) {
      const maxMeters = hazardFilters.maxDistanceKm * 1000;
      list = list.filter(
        (h) =>
          computeDistanceMeters(
            userLocation.latitude,
            userLocation.longitude,
            h.latitude,
            h.longitude,
          ) <= maxMeters,
      );
    }

    const q = searchQuery.trim().toLowerCase();
    if (q.length > 0) {
      list = list.filter((h) => {
        const meta = CATEGORY_META[h.category];
        return (
          (h.landmark_context || '').toLowerCase().includes(q) ||
          (h.sub_tag || '').toLowerCase().includes(q) ||
          meta.name.toLowerCase().includes(q) ||
          meta.nameBn.toLowerCase().includes(q) ||
          h.severity.toLowerCase().includes(q)
        );
      });
    }

    return list;
  }, [
    hazards,
    viewMode,
    categoryFilter,
    hazardFilters,
    searchQuery,
    userLocation,
  ]);

  const searchSuggestions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (q.length === 0) return [];

    const hazardMatches = hazards
      .filter((h) => h.status !== 'resolved' && h.status !== 'expired')
      .filter((h) => {
        const meta = CATEGORY_META[h.category];
        return (
          (h.landmark_context || '').toLowerCase().includes(q) ||
          (h.sub_tag || '').toLowerCase().includes(q) ||
          meta.name.toLowerCase().includes(q) ||
          meta.nameBn.toLowerCase().includes(q)
        );
      })
      .slice(0, 4)
      .map((h) => ({
        key: `hazard-${h.id}`,
        kind: 'hazard' as const,
        title: h.landmark_context || CATEGORY_META[h.category].name,
        subtitle: `${CATEGORY_META[h.category].name}${h.sub_tag ? ` · ${h.sub_tag}` : ''}`,
        latitude: h.latitude,
        longitude: h.longitude,
        hazard: h,
      }));

    const landmarkMatches = DHAKA_STREETS.filter((s) =>
      s.label.toLowerCase().includes(q),
    )
      .slice(0, 4)
      .map((s) => ({
        key: `landmark-${s.label}`,
        kind: 'landmark' as const,
        title: s.label,
        subtitle: 'Dhaka Landmark',
        latitude: s.latitude,
        longitude: s.longitude,
        hazard: null,
      }));

    return [...hazardMatches, ...landmarkMatches].slice(0, 6);
  }, [hazards, searchQuery]);

  const selectedHazard = useMemo(
    () => filteredHazards.find((h) => h.id === selectedHazardId) ?? null,
    [filteredHazards, selectedHazardId],
  );

  // FR-16: Detect active extortion choke-points within 2km when Driver/Biker mode is active
  const nearestExtortionChokepoint = useMemo(() => {
    if (viewMode !== 'driver_biker') return null;

    const activeExtortions = hazards.filter(
      (h) =>
        h.category === 'extortion_spot' &&
        h.status !== 'resolved' &&
        h.status !== 'expired',
    );
    if (activeExtortions.length === 0) return null;

    let best: { hazard: HazardRecord; distanceMeters: number } | null = null;
    for (const h of activeExtortions) {
      const distFromUser = computeDistanceMeters(
        userLocation.latitude,
        userLocation.longitude,
        h.latitude,
        h.longitude,
      );
      if (distFromUser > 2000) continue;

      // If the user is moving with a known heading, NEVER alert on choke-points BEHIND them
      if (userHeading !== null && distFromUser > 25) {
        const bearingToChoke = computeBearingDegrees(
          userLocation.latitude,
          userLocation.longitude,
          h.latitude,
          h.longitude,
        );
        if (smallestAngleDiff(userHeading, bearingToChoke) > 95) {
          continue;
        }
      }

      if (!best || distFromUser < best.distanceMeters) {
        best = { hazard: h, distanceMeters: distFromUser };
      }
    }
    return best;
  }, [viewMode, hazards, userLocation, userHeading]);

  useEffect(() => {
    if (!webViewReady || !webViewRef.current) return;
    const payload = JSON.stringify(filteredHazards);
    webViewRef.current.injectJavaScript(
      `window.renderHazards && window.renderHazards(${payload}); true;`,
    );
  }, [filteredHazards, webViewReady]);

  useEffect(() => {
    if (!webViewReady || !webViewRef.current) return;
    const payload = JSON.stringify(filteredHazards);
    webViewRef.current.injectJavaScript(
      `window.renderDangerRings && window.renderDangerRings(${showDangerRings}, ${payload}); true;`,
    );
  }, [showDangerRings, filteredHazards, webViewReady]);

  useEffect(() => {
    if (!webViewReady || !webViewRef.current) return;
    webViewRef.current.injectJavaScript(
      `window.setMapTheme && window.setMapTheme(${isNighttime}, ${highContrastMap}); true;`,
    );
  }, [isNighttime, highContrastMap, webViewReady]);

  const handleWebViewMessage = useCallback(
    (event: WebViewMessageEvent) => {
      try {
        const msg = JSON.parse(event.nativeEvent.data);
        if (msg?.type === 'navPanned') {
          setNavPannedAway(true);
          return;
        }
        if (
          msg?.type === 'region' &&
          typeof msg.latitude === 'number' &&
          typeof msg.longitude === 'number'
        ) {
          setMapCenter({ latitude: msg.latitude, longitude: msg.longitude });
        } else if (msg?.type === 'select' && typeof msg.id === 'string') {
          if (isNavigatingRef.current) {
            setSelectedHazardId(msg.id);
            return;
          }
          setTappedLocation(null);
          setRouteOptions([]);
          webViewRef.current?.injectJavaScript(
            'window.clearSafeRoute && window.clearSafeRoute(); true;',
          );
          setSelectedHazardId(msg.id);
        } else if (
          (msg?.type === 'mapTap' || msg?.type === 'PIN_DRAGGED') &&
          typeof msg.latitude === 'number' &&
          typeof msg.longitude === 'number'
        ) {
          if (isNavigatingRef.current) return;
          setSelectedHazardId(null);
          setRouteOptions([]);
          webViewRef.current?.injectJavaScript(
            'window.clearSafeRoute && window.clearSafeRoute(); true;',
          );
          const initialTapped = resolveDhakaTappedLocation(
            msg.latitude,
            msg.longitude,
            userLocation,
          );
          setTappedLocation(initialTapped);
          reverseGeocodeOsm(msg.latitude, msg.longitude).then((realName) => {
            if (!realName) return;
            setTappedLocation((prev) =>
              prev &&
              prev.latitude === msg.latitude &&
              prev.longitude === msg.longitude
                ? { ...prev, label: realName }
                : prev,
            );
          });
        }
      } catch {
        // Ignore malformed messages
      }
    },
    [userLocation],
  );

  const handleZoomIn = () => {
    webViewRef.current?.injectJavaScript('map.zoomIn(); true;');
  };

  const handleZoomOut = () => {
    webViewRef.current?.injectJavaScript('map.zoomOut(); true;');
  };

  const handleLocate = async () => {
    // Immediately center on current known GPS position so button feels instant
    if (hasRealGpsFix) {
      setMapCenter(userLocation);
      webViewRef.current?.injectJavaScript(
        `window.focusUserLocation && window.focusUserLocation(${userLocation.latitude}, ${userLocation.longitude}, 16); true;`,
      );
    }
    try {
      const perm = await Location.requestForegroundPermissionsAsync();
      if (perm.granted) {
        const pos = await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.High,
        });
        const realCoords = {
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
        };
        const acc =
          typeof pos.coords.accuracy === 'number' ? pos.coords.accuracy : 25;
        lastGoodGpsRef.current = { ...realCoords, accuracy: acc };
        setUserLocation(realCoords);
        setMapCenter(realCoords);
        setHasRealGpsFix(true);
        if (typeof pos.coords.accuracy === 'number') {
          setGpsAccuracyMeters(pos.coords.accuracy);
        }
        webViewRef.current?.injectJavaScript(
          `window.focusUserLocation && window.focusUserLocation(${realCoords.latitude}, ${realCoords.longitude}, 16); true;`,
        );
        return;
      }
    } catch {
      // Fallback below
    }
    setMapCenter(userLocation);
    webViewRef.current?.injectJavaScript(
      `window.focusUserLocation && window.focusUserLocation(${userLocation.latitude}, ${userLocation.longitude}, 16); true;`,
    );
  };

  const hasActiveFilter =
    viewMode !== 'all' ||
    categoryFilter !== 'all' ||
    searchQuery.trim().length > 0;

  const activeTab: BottomTab =
    reportModalVisible || fullReportVisible
      ? 'report'
      : alertsSheetOpen
        ? 'alerts'
        : 'map';

  const topInset = Platform.OS === 'android' ? 10 : 48;
  const hasActiveRoutes = routeOptions.length > 0;

  const safestOption = useMemo(
    () =>
      routeOptions.find(
        (r) => r.id === 'safest' || r.label === 'Safest Route',
      ) ?? routeOptions[0],
    [routeOptions],
  );
  const fastestOption = useMemo(
    () =>
      routeOptions.find(
        (r) => r.id === 'fastest' || r.label === 'Fastest Route',
      ) ?? routeOptions[1],
    [routeOptions],
  );
  const hazardsAvoidedCount = useMemo(() => {
    if (!safestOption) return 0;
    const diffFromFastest =
      (fastestOption?.hazardsNearRoute ?? 0) - safestOption.hazardsNearRoute;
    const diffFromCorridor = corridorHazardCount - safestOption.hazardsNearRoute;
    return Math.max(0, diffFromFastest, diffFromCorridor);
  }, [safestOption, fastestOption, corridorHazardCount]);

  const activeRouteOption = useMemo(
    () =>
      routeOptions.find((r) => r.id === selectedRouteId) ??
      routeOptions[0] ??
      null,
    [routeOptions, selectedRouteId],
  );

  const navProgress = useMemo(() => {
    if (!isNavigating || !activeRouteOption) return null;
    return computeNavProgress(
      activeRouteOption.coordinates,
      userLocation.latitude,
      userLocation.longitude,
      viewMode === 'driver_biker',
      locale,
    );
  }, [isNavigating, activeRouteOption, userLocation, viewMode, locale]);

  const handleStartNavigation = useCallback(() => {
    if (!activeRouteOption) return;
    setSelectedHazardId(null);
    setSearchDropdownOpen(false);
    setIsNavigating(true);
    isNavigatingRef.current = true;
    setNavPannedAway(false);
    lastSpokenNavKeyRef.current = '';
    lastAutoRerouteAtRef.current = Date.now();

    const initialProg = computeNavProgress(
      activeRouteOption.coordinates,
      userLocation.latitude,
      userLocation.longitude,
      viewMode === 'driver_biker',
      locale,
    );
    const startBearing =
      initialProg?.routeBearing ?? userHeadingRef.current ?? null;
    const bearingArg = startBearing !== null ? String(Math.round(startBearing)) : 'null';

    // Show only the selected route during active navigation
    syncRoutesToWebView([activeRouteOption], activeRouteOption.id, false);
    webViewRef.current?.injectJavaScript(
      `window.startNavigationCamera && window.startNavigationCamera(${userLocation.latitude}, ${userLocation.longitude}, ${bearingArg}); true;`,
    );

    if (!navVoiceMuted && initialProg) {
      lastSpokenNavKeyRef.current = initialProg.speechKey;
      Speech.stop();
      Speech.speak(
        locale === 'bn'
          ? `নিরাপদ যাত্রা শুরু হয়েছে। ${initialProg.instruction}`
          : `Starting safe navigation. ${initialProg.instruction}`,
        { language: locale === 'bn' ? 'bn-BD' : 'en-US', rate: 0.98 },
      );
    }
  }, [
    activeRouteOption,
    userLocation,
    viewMode,
    locale,
    navVoiceMuted,
    syncRoutesToWebView,
  ]);

  const handleStopNavigation = useCallback(() => {
    clearSafeRoute();
  }, [clearSafeRoute]);

  const handleRecenterNavigation = useCallback(() => {
    setNavPannedAway(false);
    const bearing =
      userHeadingRef.current ?? navProgress?.routeBearing ?? null;
    const bearingArg = bearing !== null ? String(Math.round(bearing)) : 'null';
    webViewRef.current?.injectJavaScript(
      `window.recenterNavigationCamera && window.recenterNavigationCamera(${userLocation.latitude}, ${userLocation.longitude}, ${bearingArg}); true;`,
    );
  }, [userLocation, navProgress]);

  // Live navigation camera follow, voice turn updates, and off-route auto-reroute
  useEffect(() => {
    if (!isNavigating || !navProgress) return;
    const bearing = userHeading ?? navProgress.routeBearing ?? null;
    const bearingArg = bearing !== null ? String(Math.round(bearing)) : 'null';
    webViewRef.current?.injectJavaScript(
      `window.updateNavigationCamera && window.updateNavigationCamera(${userLocation.latitude}, ${userLocation.longitude}, ${bearingArg}); true;`,
    );

    if (!navVoiceMuted && navProgress.speechKey !== lastSpokenNavKeyRef.current) {
      lastSpokenNavKeyRef.current = navProgress.speechKey;
      Speech.stop();
      Speech.speak(navProgress.instruction, {
        language: locale === 'bn' ? 'bn-BD' : 'en-US',
        rate: 0.98,
      });
    }

    // Auto-reroute if user drifts >55m off the active route (throttled to every 12s)
    if (
      !navProgress.arrived &&
      navProgress.distToRouteMeters > 55 &&
      routeDestination &&
      !routeLoading &&
      Date.now() - lastAutoRerouteAtRef.current > 12000
    ) {
      lastAutoRerouteAtRef.current = Date.now();
      handleFindSafeRoute(
        routeDestination.latitude,
        routeDestination.longitude,
        routeTargetLabel,
      );
    }
  }, [
    isNavigating,
    navProgress,
    userLocation,
    userHeading,
    navVoiceMuted,
    locale,
    routeDestination,
    routeTargetLabel,
    routeLoading,
    handleFindSafeRoute,
  ]);

  return (
    <View style={[styles.container, { backgroundColor: theme.mapBg }]}>
      <StatusBar
        barStyle={theme.statusBarStyle}
        backgroundColor={theme.headerBg}
        translucent={false}
      />

      <WebView
        ref={webViewRef}
        style={[styles.map, { backgroundColor: theme.mapBg }]}
        source={{ html: LEAFLET_HTML }}
        originWhitelist={['*']}
        javaScriptEnabled
        domStorageEnabled
        onLoadEnd={() => setWebViewReady(true)}
        onMessage={handleWebViewMessage}
      />

      {/* Active Turn-by-Turn Navigation Top Banner (hidden when Alerts/Report overlays are open) */}
      {isNavigating &&
      navProgress &&
      !alertsSheetOpen &&
      !fullReportVisible &&
      !reportModalVisible ? (
        <View style={[styles.navTopBanner, { top: topInset + 8 }]}>
          <View style={styles.navTopIconCircle}>
            <MapUiIcon
              name={
                navProgress.turnType === 'left'
                  ? 'turn-left'
                  : navProgress.turnType === 'right'
                    ? 'turn-right'
                    : navProgress.turnType === 'arrive'
                      ? 'flag'
                      : 'turn-straight'
              }
              size={24}
              color="#FFFFFF"
            />
          </View>
          <View style={styles.navTopTextCol}>
            <Text style={styles.navTopInstruction} numberOfLines={1}>
              {navProgress.instruction}
            </Text>
            <Text style={styles.navTopSub} numberOfLines={1}>
              {routeLoading
                ? locale === 'bn'
                  ? 'নিরাপদ রুট আপডেট হচ্ছে...'
                  : 'Recalculating safe route...'
                : `${locale === 'bn' ? 'গন্তব্য: ' : 'Toward '}${routeTargetLabel}`}
            </Text>
          </View>
          <TouchableOpacity
            style={styles.navVoiceBtn}
            onPress={() => {
              setNavVoiceMuted((prev) => {
                const next = !prev;
                if (next) Speech.stop();
                return next;
              });
            }}
            activeOpacity={0.8}
          >
            <MapUiIcon
              name={navVoiceMuted ? 'volume-off' : 'volume-on'}
              size={18}
              color="#FFFFFF"
            />
          </TouchableOpacity>
        </View>
      ) : (
      /* Top Header, Search Bar & Category Pills */
      <View
        style={[
          styles.headerPanel,
          {
            backgroundColor: theme.headerBg,
            borderBottomColor: theme.border,
            paddingTop: topInset,
          },
        ]}
      >
        <View style={styles.appHeader}>
          <Text style={[styles.appTitle, { color: theme.text }]}>
            {copy.title}
          </Text>
          <View style={styles.headerRight}>
            <TouchableOpacity
              style={[
                styles.demoBadge,
                appMode === 'main' && {
                  backgroundColor: 'rgba(16, 185, 129, 0.18)',
                  borderColor: '#10B981',
                },
              ]}
              onPress={() =>
                setAppMode((m) => (m === 'main' ? 'test' : 'main'))
              }
              activeOpacity={0.8}
            >
              <Text
                style={[
                  styles.demoBadgeText,
                  appMode === 'main' && { color: '#34D399' },
                ]}
              >
                {appMode === 'main' ? 'LIVE' : 'TEST'}
              </Text>
            </TouchableOpacity>

            {/* Auth & Profile Header Button next to বাংলা pill */}
            <TouchableOpacity
              style={[
                styles.profileHeaderBtn,
                {
                  backgroundColor: currentUser
                    ? isUserTrusted
                      ? 'rgba(16, 185, 129, 0.18)'
                      : theme.primarySurface
                    : theme.pillBg,
                  borderColor: currentUser
                    ? isUserTrusted
                      ? '#10B981'
                      : theme.primary
                    : theme.borderStrong,
                },
              ]}
              onPress={() => {
                if (currentUser) {
                  setProfileModalOpen(true);
                } else {
                  setAuthModalOpen(true);
                }
              }}
              activeOpacity={0.8}
              accessibilityLabel="Open citizen profile or sign in"
            >
              <MapUiIcon
                name={isUserTrusted ? 'shield-user' : 'user'}
                size={13}
                color={
                  currentUser
                    ? isUserTrusted
                      ? '#34D399'
                      : theme.primary
                    : theme.localeText
                }
              />
              {currentUser ? (
                <>
                  <Text
                    style={[
                      styles.profileHeaderBtnText,
                      {
                        color: isUserTrusted ? '#34D399' : theme.primaryText,
                      },
                    ]}
                    numberOfLines={1}
                  >
                    {currentUser.display_name.split(' ')[0]}
                  </Text>
                  <View
                    style={[
                      styles.profileStatusDot,
                      {
                        backgroundColor: isUserTrusted ? '#10B981' : '#3B82F6',
                      },
                    ]}
                  />
                </>
              ) : (
                <Text
                  style={[
                    styles.profileHeaderBtnText,
                    { color: theme.localeText },
                  ]}
                >
                  {locale === 'bn' ? 'লগইন' : 'Sign In'}
                </Text>
              )}
            </TouchableOpacity>

            <TouchableOpacity
              style={[
                styles.localePill,
                {
                  backgroundColor: theme.pillBg,
                  borderColor: theme.borderStrong,
                },
              ]}
              onPress={() => setLocale((l) => (l === 'en' ? 'bn' : 'en'))}
              activeOpacity={0.8}
            >
              <Text style={[styles.localePillText, { color: theme.localeText }]}>
                {locale === 'en' ? 'বাংলা' : 'EN'}
              </Text>
            </TouchableOpacity>
            <View
              style={[
                styles.locationPill,
                {
                  backgroundColor: theme.pillBg,
                  borderColor: theme.borderStrong,
                },
              ]}
            >
              <Text style={[styles.locationText, { color: theme.pillText }]}>
                {t.cityBadge}
              </Text>
            </View>
          </View>
        </View>

        {/* Search Bar */}
        <View
          style={[
            styles.searchBar,
            {
              backgroundColor: theme.searchBg,
              borderColor: theme.border,
            },
          ]}
        >
          <MapUiIcon name="search" size={18} color={theme.textSecondary} />
          <TextInput
            style={[styles.searchInput, { color: theme.text }]}
            placeholder={t.searchPlaceholder}
            placeholderTextColor={theme.searchPlaceholder}
            value={searchQuery}
            onChangeText={(text) => {
              setSearchQuery(text);
              setSearchDropdownOpen(text.trim().length > 0);
            }}
            onFocus={() => {
              if (searchQuery.trim().length > 0) {
                setSearchDropdownOpen(true);
              }
            }}
            returnKeyType="search"
          />
          {searchQuery.trim().length > 0 && (
            <TouchableOpacity
              style={styles.searchClearBtn}
              onPress={() => {
                setSearchQuery('');
                setSearchDropdownOpen(false);
              }}
              activeOpacity={0.8}
            >
              <Text
                style={[styles.searchClearText, { color: theme.textSecondary }]}
              >
                {locale === 'bn' ? 'মুছুন' : 'Clear'}
              </Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity
            style={[
              styles.searchFilterBtn,
              {
                backgroundColor: theme.filterBtnBg,
                borderColor: theme.filterBtnBorder,
              },
              (filterModalOpen || hasActiveModalFilters || hasActiveFilter) && {
                borderColor: theme.primary,
                backgroundColor: theme.primarySurface,
              },
            ]}
            onPress={() => {
              setLayersModalOpen(false);
              setSearchDropdownOpen(false);
              setFilterModalOpen(true);
            }}
            activeOpacity={0.8}
          >
            <MapUiIcon
              name="options"
              size={18}
              color={
                filterModalOpen || hasActiveModalFilters || hasActiveFilter
                  ? theme.primaryText
                  : theme.filterBtnIcon
              }
            />
            {hasActiveModalFilters && <View style={styles.filterActiveDot} />}
          </TouchableOpacity>
        </View>

        {/* Live Search Autocomplete Dropdown */}
        {searchDropdownOpen && searchSuggestions.length > 0 && (
          <View
            style={[
              styles.searchDropdown,
              {
                backgroundColor: theme.surface,
                borderColor: theme.border,
              },
            ]}
          >
            {searchSuggestions.map((item, idx) => (
              <TouchableOpacity
                key={item.key}
                style={[
                  styles.searchSuggestionRow,
                  idx < searchSuggestions.length - 1 && {
                    borderBottomWidth: 1,
                    borderBottomColor: theme.border,
                  },
                ]}
                onPress={() => {
                  setSearchDropdownOpen(false);
                  if (item.kind === 'hazard' && item.hazard) {
                    clearTappedPinOnMap();
                    setSelectedHazardId(item.hazard.id);
                    webViewRef.current?.injectJavaScript(
                      `window.clearTappedPin && window.clearTappedPin(); window.focusHazard && window.focusHazard(${item.latitude}, ${item.longitude}); true;`,
                    );
                  } else {
                    setSelectedHazardId(null);
                    clearSafeRoute();
                    setTappedLocation(
                      resolveDhakaTappedLocation(
                        item.latitude,
                        item.longitude,
                        userLocation,
                      ),
                    );
                    webViewRef.current?.injectJavaScript(
                      `window.placeTappedPin && window.placeTappedPin(${item.latitude}, ${item.longitude}); window.focusHazard && window.focusHazard(${item.latitude}, ${item.longitude}); true;`,
                    );
                  }
                }}
                activeOpacity={0.8}
              >
                <MapUiIcon
                  name={item.kind === 'hazard' ? 'warning' : 'location'}
                  size={16}
                  color={item.kind === 'hazard' ? '#F59E0B' : theme.primary}
                />
                <View style={styles.searchSuggestionTextWrap}>
                  <Text
                    style={[
                      styles.searchSuggestionTitle,
                      { color: theme.text },
                    ]}
                    numberOfLines={1}
                  >
                    {item.title}
                  </Text>
                  <Text
                    style={[
                      styles.searchSuggestionSub,
                      { color: theme.textSecondary },
                    ]}
                    numberOfLines={1}
                  >
                    {item.subtitle}
                  </Text>
                </View>
              </TouchableOpacity>
            ))}
          </View>
        )}

        {/* Horizontal Category Pills */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.moduleRow}
        >
          {MODULE_ORDER.map((catId) => {
            const meta = CATEGORY_META[catId];
            const active = categoryFilter === catId;
            const accent = isNighttime ? meta.color : meta.lightColor;
            const activeSurface = isNighttime
              ? meta.surface
              : meta.lightSurface;
            const pillLabel =
              catId === 'extortion_spot'
                ? t.categories['ChandaAlert']
                : catId === 'unlit_alley'
                  ? t.categories['Dark-Zone Safety']
                  : catId === 'waterlogging'
                    ? locale === 'bn'
                      ? t.categories.WaterLogging
                      : meta.name
                    : catId === 'pothole_manhole'
                      ? t.categories['Road Hazard']
                      : locale === 'bn'
                        ? meta.nameBn
                        : meta.name;

            return (
              <TouchableOpacity
                key={catId}
                style={[
                  styles.modulePill,
                  {
                    backgroundColor: theme.chipBg,
                    borderColor: theme.border,
                  },
                  active && {
                    borderColor: accent,
                    backgroundColor: activeSurface,
                  },
                ]}
                onPress={() =>
                  setCategoryFilter((prev) => (prev === catId ? 'all' : catId))
                }
                activeOpacity={0.8}
              >
                <View
                  style={[
                    styles.moduleIconCircle,
                    { backgroundColor: activeSurface },
                  ]}
                >
                  <HazardCategoryIcon
                    category={catId}
                    color={accent}
                    size={15}
                  />
                </View>
                <Text
                  style={[
                    styles.modulePillText,
                    { color: theme.chipText },
                    active && { color: accent, fontWeight: '700' },
                  ]}
                >
                  {pillLabel}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      </View>
      )}

      {/* Dismissible Live Proximity Geofencing Danger HUD Banner (FR-18, FR-19, FR-20, FR-21) */}
      {proximityAlert ? (
        <View style={[styles.proximityBanner, { top: topInset + 148 }]}>
          <View style={styles.proximityBannerTopRow}>
            <TouchableOpacity
              style={styles.proximityBannerContent}
              activeOpacity={0.85}
              onPress={() => {
                setSelectedHazardId(proximityAlert.hazard.id);
                webViewRef.current?.injectJavaScript(
                  `window.focusHazard && window.focusHazard(${proximityAlert.hazard.latitude}, ${proximityAlert.hazard.longitude}); true;`,
                );
              }}
            >
              <Text style={styles.proximityBannerTitle} numberOfLines={1}>
                {locale === 'bn'
                  ? `⚠️ সামনেই উচ্চ ঝুঁকি (${proximityAlert.distanceMeters}m দূরে)!`
                  : `⚠️ High-Risk Hazard ${proximityAlert.distanceMeters}m ahead!`}
              </Text>
              <Text style={styles.proximityBannerSub} numberOfLines={1}>
                {proximityAlert.hazard.landmark_context ||
                  CATEGORY_META[proximityAlert.hazard.category]?.name}
              </Text>
              {proximityAlert.isNightPriority && (
                <View style={styles.proximityNightBadge}>
                  <Text style={styles.proximityNightBadgeText}>
                    {locale === 'bn'
                      ? '🌙 রাতের অগ্রাধিকার সতর্কতা (৬PM–৬AM)'
                      : '🌙 Night Priority Alert (6PM–6AM)'}
                  </Text>
                </View>
              )}
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.proximityBannerClose}
              onPress={() => {
                Speech.stop();
                dismissedProximityIdsRef.current.add(proximityAlert.hazard.id);
                setProximityAlert(null);
              }}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Text style={styles.proximityBannerCloseText}>✕</Text>
            </TouchableOpacity>
          </View>

          <TouchableOpacity
            style={styles.proximityDetourBtn}
            activeOpacity={0.85}
            disabled={routeLoading}
            onPress={() => {
              const h = proximityAlert.hazard;
              dismissedProximityIdsRef.current.add(h.id);
              setProximityAlert(null);

              // If the user already tapped a destination on the map, route there safely
              if (tappedLocation) {
                handleFindSafeRoute(
                  tappedLocation.latitude,
                  tappedLocation.longitude,
                  tappedLocation.label,
                );
                return;
              }

              // Otherwise project ~200m along the dominant corridor axis from user's road
              // (avoids shooting diagonally into random residential dead-ends)
              const dLat = h.latitude - userLocation.latitude;
              const dLng = h.longitude - userLocation.longitude;
              const stepDeg = 0.0018; // ~200m
              let destLat = userLocation.latitude;
              let destLng = userLocation.longitude;
              if (Math.abs(dLat) >= Math.abs(dLng)) {
                destLat = Number(
                  (userLocation.latitude + (dLat >= 0 ? stepDeg : -stepDeg)).toFixed(6),
                );
              } else {
                destLng = Number(
                  (userLocation.longitude + (dLng >= 0 ? stepDeg : -stepDeg)).toFixed(6),
                );
              }

              const cleanedContext = (h.landmark_context || '')
                .replace(/\[Ambient Light:[^\]]*\]/gi, '')
                .trim();
              const bypassTargetName =
                cleanedContext ||
                (locale === 'bn'
                  ? CATEGORY_META[h.category]?.nameBn
                  : CATEGORY_META[h.category]?.name);
              const bypassLabel =
                locale === 'bn'
                  ? `নিরাপদ বিকল্প (${bypassTargetName})`
                  : `Safe Bypass (${bypassTargetName})`;
              handleFindSafeRoute(destLat, destLng, bypassLabel);
            }}
          >
            {routeLoading ? (
              <ActivityIndicator size="small" color="#06281E" />
            ) : (
              <>
                <MapUiIcon name="git-branch" size={14} color="#06281E" />
                <Text style={styles.proximityDetourBtnText}>
                  {locale === 'bn' ? '🛡️ নিরাপদ পথ নিন' : '🛡️ Take Safe Detour'}
                </Text>
              </>
            )}
          </TouchableOpacity>
        </View>
      ) : demoMode ? (
        /* Discreet Live Demo Proximity Check Pill (visible in Test Mode only) */
        <TouchableOpacity
          style={[
            styles.testAlertChip,
            {
              top: topInset + 148,
              backgroundColor: isNighttime
                ? 'rgba(22, 29, 44, 0.92)'
                : 'rgba(255, 255, 255, 0.94)',
              borderColor: 'rgba(245, 158, 11, 0.45)',
            },
          ]}
          onPress={handleTriggerProximityCheck}
          activeOpacity={0.85}
        >
          <MapUiIcon name="warning" size={13} color="#F59E0B" />
          <Text style={[styles.testAlertChipText, { color: '#F59E0B' }]}>
            {locale === 'bn' ? 'টেস্ট অ্যালার্ট' : 'Test Alert'}
          </Text>
        </TouchableOpacity>
      ) : null}

      {/* Subtle Low GPS Accuracy Banner (>120m so indoor ±65-100m doesn't spam, NFR-18) */}
      {gpsAccuracyMeters !== null &&
        gpsAccuracyMeters > 120 &&
        !gpsBannerDismissed &&
        !proximityAlert && (
          <View
            style={[
              styles.lowGpsBanner,
              {
                top: topInset + 186,
                backgroundColor: theme.noticeBg,
                borderColor: theme.noticeBorder,
              },
            ]}
          >
            <MapUiIcon name="location" size={14} color={theme.noticeText} />
            <Text
              style={[styles.lowGpsBannerText, { color: theme.noticeText }]}
              numberOfLines={2}
            >
              {locale === 'bn'
                ? `কম GPS নির্ভুলতা (±${Math.round(gpsAccuracyMeters)}মি) — সঠিক পিন বসাতে ম্যাপে ট্যাপ করুন।`
                : `Low GPS accuracy (±${Math.round(gpsAccuracyMeters)}m) — tap the map manually to place pins accurately.`}
            </Text>
            <TouchableOpacity
              onPress={() => setGpsBannerDismissed(true)}
              hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
            >
              <Text
                style={[styles.lowGpsCloseText, { color: theme.noticeText }]}
              >
                ✕
              </Text>
            </TouchableOpacity>
          </View>
        )}

      {/* FR-16: Driver/Biker Auto Side-Street Detour Suggestion Banner */}
      {viewMode === 'driver_biker' &&
        nearestExtortionChokepoint &&
        !driverBypassDismissed &&
        !hasActiveRoutes &&
        !proximityAlert && (
          <View style={[styles.driverBypassBanner, { top: topInset + 186 }]}>
            <View style={styles.proximityBannerTopRow}>
              <TouchableOpacity
                style={styles.proximityBannerContent}
                activeOpacity={0.85}
                onPress={() => {
                  const h = nearestExtortionChokepoint.hazard;
                  setSelectedHazardId(h.id);
                  webViewRef.current?.injectJavaScript(
                    `window.focusHazard && window.focusHazard(${h.latitude}, ${h.longitude}); true;`,
                  );
                }}
              >
                <Text style={styles.driverBypassTitle} numberOfLines={1}>
                  {locale === 'bn'
                    ? `🛑 সামনে চাঁদা পয়েন্ট (${nearestExtortionChokepoint.distanceMeters}মি) — বিকল্প পাশের রাস্তা দেখুন`
                    : `🛑 Extortion Choke-Point ahead (${nearestExtortionChokepoint.distanceMeters}m) — Tap for Side-Street Detour`}
                </Text>
                <Text style={styles.driverBypassSub} numberOfLines={1}>
                  {nearestExtortionChokepoint.hazard.landmark_context ||
                    CATEGORY_META.extortion_spot.name}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.proximityBannerClose}
                onPress={() => setDriverBypassDismissed(true)}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <Text style={styles.proximityBannerCloseText}>✕</Text>
              </TouchableOpacity>
            </View>

            <TouchableOpacity
              style={styles.driverBypassBtn}
              activeOpacity={0.85}
              disabled={routeLoading}
              onPress={() => {
                const h = nearestExtortionChokepoint.hazard;
                // Compute a safe destination past the extortion choke-point (~400m beyond)
                const dLat = h.latitude - userLocation.latitude;
                const dLng = h.longitude - userLocation.longitude;
                const mag = Math.sqrt(dLat * dLat + dLng * dLng) || 0.001;
                const destLat = Number(
                  (h.latitude + (dLat / mag) * 0.0038).toFixed(6),
                );
                const destLng = Number(
                  (h.longitude + (dLng / mag) * 0.0038).toFixed(6),
                );
                const detourLabel =
                  locale === 'bn'
                    ? `বিকল্প পাশের রাস্তা (${h.landmark_context || 'চাঁদা পয়েন্ট বাইপাস'})`
                    : `Side-Street Detour (${h.landmark_context || 'Extortion Bypass'})`;
                setDriverBypassDismissed(true);
                handleFindSafeRoute(destLat, destLng, detourLabel);
              }}
            >
              {routeLoading ? (
                <ActivityIndicator size="small" color="#1E1B18" />
              ) : (
                <>
                  <MapUiIcon name="git-branch" size={14} color="#1E1B18" />
                  <Text style={styles.driverBypassBtnText}>
                    {locale === 'bn'
                      ? '🏍️ বিকল্প পাশের রাস্তা দেখুন'
                      : '🏍️ Suggest Side-Street Detour'}
                  </Text>
                </>
              )}
            </TouchableOpacity>
          </View>
        )}

      {/* Layer Status Toast */}
      {layerToast && !proximityAlert && (
        <View
          style={[
            styles.layerToastBadge,
            {
              top: topInset + 186,
              backgroundColor: theme.surface,
              borderColor: showDangerRings ? '#EF4444' : theme.border,
            },
          ]}
        >
          <Text style={[styles.layerToastText, { color: theme.text }]}>
            {layerToast}
          </Text>
        </View>
      )}

      {/* Right-Side Floating Map Controls (Zoom +, Zoom -, Layers, Locate) */}
      <View
        style={[
          styles.mapControls,
          { top: isNavigating ? topInset + 96 : topInset + 148 },
        ]}
      >
        <TouchableOpacity
          style={[
            styles.mapControlBtn,
            {
              backgroundColor: theme.controlBg,
              borderColor: theme.controlBorder,
            },
          ]}
          onPress={handleZoomIn}
          activeOpacity={0.8}
        >
          <MapUiIcon name="add" size={20} color={theme.controlIcon} />
        </TouchableOpacity>
        <TouchableOpacity
          style={[
            styles.mapControlBtn,
            {
              backgroundColor: theme.controlBg,
              borderColor: theme.controlBorder,
            },
          ]}
          onPress={handleZoomOut}
          activeOpacity={0.8}
        >
          <MapUiIcon name="remove" size={20} color={theme.controlIcon} />
        </TouchableOpacity>
        <TouchableOpacity
          style={[
            styles.mapControlBtn,
            {
              backgroundColor: theme.controlBg,
              borderColor: theme.controlBorder,
            },
            showDangerRings && {
              borderColor: '#EF4444',
              backgroundColor: 'rgba(239, 68, 68, 0.2)',
            },
          ]}
          onPress={() => setLayersModalOpen(true)}
          onLongPress={handleToggleDangerRings}
          activeOpacity={0.8}
        >
          <MapUiIcon
            name="layers"
            size={19}
            color={showDangerRings ? '#F87171' : theme.controlIcon}
          />
        </TouchableOpacity>
        <TouchableOpacity
          style={[
            styles.mapControlBtn,
            {
              backgroundColor: theme.controlBg,
              borderColor: theme.controlBorder,
            },
          ]}
          onPress={handleLocate}
          activeOpacity={0.8}
        >
          <MapUiIcon name="locate" size={20} color={theme.controlIcon} />
        </TouchableOpacity>
      </View>

      {/* Floating Map Options Popover Card */}
      <Modal
        visible={layersModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setLayersModalOpen(false)}
      >
        <TouchableOpacity
          style={[styles.popoverBackdrop, { paddingTop: topInset + 148 }]}
          activeOpacity={1}
          onPress={() => setLayersModalOpen(false)}
        >
          <TouchableOpacity
            activeOpacity={1}
            style={[
              styles.layersCard,
              {
                backgroundColor: theme.surface,
                borderColor: theme.border,
              },
            ]}
            onPress={(e) => e.stopPropagation()}
          >
            <View style={styles.layersHeader}>
              <Text style={[styles.layersTitle, { color: theme.text }]}>
                {copy.mapOptions}
              </Text>
              <TouchableOpacity
                style={[
                  styles.layersCloseBtn,
                  {
                    backgroundColor: theme.closeBtnBg,
                    borderColor: theme.borderStrong,
                  },
                ]}
                onPress={() => setLayersModalOpen(false)}
              >
                <Text
                  style={[styles.layersCloseText, { color: theme.closeBtnText }]}
                >
                  ×
                </Text>
              </TouchableOpacity>
            </View>

            <Text
              style={[
                styles.layersSectionLabel,
                { color: theme.textSecondary },
              ]}
            >
              {copy.viewMode}
            </Text>
            {(
              [
                { id: 'all', label: 'All hazards' },
                { id: 'pedestrian_night', label: 'Pedestrian night' },
                { id: 'driver_biker', label: 'Driver / Biker' },
              ] as const
            ).map((mode) => {
              const active = viewMode === mode.id;
              return (
                <TouchableOpacity
                  key={mode.id}
                  style={[
                    styles.layersOption,
                    {
                      backgroundColor: theme.surfaceElevated,
                      borderColor: theme.borderStrong,
                    },
                    active && {
                      borderColor: theme.primary,
                      backgroundColor: theme.primarySurface,
                    },
                  ]}
                  onPress={() => {
                    setViewMode(mode.id);
                    if (mode.id === 'driver_biker') {
                      setDriverBypassDismissed(false);
                    }
                    setLayersModalOpen(false);
                  }}
                >
                  <Text
                    style={[
                      styles.layersOptionText,
                      { color: theme.text },
                      active && { color: theme.primaryText },
                    ]}
                  >
                    {mode.label}
                  </Text>
                </TouchableOpacity>
              );
            })}

            <Text
              style={[
                styles.layersSectionLabel,
                { color: theme.textSecondary },
              ]}
            >
              {copy.display}
            </Text>
            <TouchableOpacity
              style={[
                styles.layersOption,
                {
                  backgroundColor: theme.surfaceElevated,
                  borderColor: theme.borderStrong,
                },
                highContrastMap && {
                  borderColor: theme.primary,
                  backgroundColor: theme.primarySurface,
                },
              ]}
              onPress={() => setHighContrastMap((v) => !v)}
            >
              <Text
                style={[
                  styles.layersOptionText,
                  { color: theme.text },
                  highContrastMap && { color: theme.primaryText },
                ]}
              >
                {highContrastMap ? 'High contrast: On' : 'High contrast: Off'}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[
                styles.layersOption,
                {
                  backgroundColor: theme.surfaceElevated,
                  borderColor: theme.borderStrong,
                },
                isNighttime && {
                  borderColor: theme.primary,
                  backgroundColor: theme.primarySurface,
                },
              ]}
              onPress={() => setIsNighttime((v) => !v)}
            >
              <Text
                style={[
                  styles.layersOptionText,
                  { color: theme.text },
                  isNighttime && { color: theme.primaryText },
                ]}
              >
                {isNighttime
                  ? 'Night mode (6PM–6AM): On'
                  : 'Night mode (6PM–6AM): Off'}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[
                styles.layersOption,
                {
                  backgroundColor: theme.surfaceElevated,
                  borderColor: theme.borderStrong,
                },
                showDangerRings && {
                  borderColor: '#EF4444',
                  backgroundColor: 'rgba(239, 68, 68, 0.16)',
                },
              ]}
              onPress={handleToggleDangerRings}
            >
              <Text
                style={[
                  styles.layersOptionText,
                  { color: theme.text },
                  showDangerRings && { color: '#FCA5A5' },
                ]}
              >
                {showDangerRings
                  ? 'Danger Radius Rings (250m): On'
                  : 'Danger Radius Rings (250m): Off'}
              </Text>
            </TouchableOpacity>

            <Text
              style={[
                styles.layersSectionLabel,
                { color: theme.textSecondary },
              ]}
            >
              APP MODE
            </Text>
            <TouchableOpacity
              style={[
                styles.layersOption,
                {
                  backgroundColor: theme.surfaceElevated,
                  borderColor: theme.borderStrong,
                },
                appMode === 'main' && {
                  borderColor: '#10B981',
                  backgroundColor: 'rgba(16, 185, 129, 0.16)',
                },
              ]}
              onPress={() => {
                setAppMode('main');
                setLayersModalOpen(false);
              }}
            >
              <Text
                style={[
                  styles.layersOptionText,
                  { color: theme.text },
                  appMode === 'main' && { color: '#34D399' },
                ]}
              >
                🟢 Main Mode (Real GPS & Live DB)
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[
                styles.layersOption,
                {
                  backgroundColor: theme.surfaceElevated,
                  borderColor: theme.borderStrong,
                },
                appMode === 'test' && {
                  borderColor: '#F59E0B',
                  backgroundColor: 'rgba(245, 158, 11, 0.16)',
                },
              ]}
              onPress={() => {
                setAppMode('test');
                setLayersModalOpen(false);
              }}
            >
              <Text
                style={[
                  styles.layersOptionText,
                  { color: theme.text },
                  appMode === 'test' && { color: '#FBBF24' },
                ]}
              >
                🧪 Test Mode (Shonir Akhra + Demo)
              </Text>
            </TouchableOpacity>
          </TouchableOpacity>
        </TouchableOpacity>
      </Modal>

      {/* Sleek Floating Multi-Route Risk Selector Card (Safest vs Fastest) */}
      {hasActiveRoutes && !selectedHazard && !isNavigating && (
        <View
          style={[
            styles.routeSelectorCard,
            {
              backgroundColor: theme.surface,
              borderColor:
                selectedRouteId === 'safest' ? '#10B981' : '#F59E0B',
            },
          ]}
        >
          <View style={styles.routeSelectorHeader}>
            <View style={styles.routeSelectorTitleWrap}>
              <Text
                style={[styles.routeSelectorTitle, { color: theme.text }]}
                numberOfLines={1}
              >
                {locale === 'bn' ? 'গন্তব্য: ' : 'Route to '}
                {routeTargetLabel}
              </Text>
              <Text
                style={[
                  styles.routeSelectorSub,
                  { color: theme.textSecondary },
                ]}
                numberOfLines={1}
              >
                {locale === 'bn'
                  ? 'লাইভ রুট তুলনা করতে নিচের কার্ডে ট্যাপ করুন'
                  : 'Tap below to toggle Safest vs Fastest route live'}
              </Text>
            </View>
            <TouchableOpacity
              style={[
                styles.tappedLocationCloseBtn,
                {
                  backgroundColor: theme.closeBtnBg,
                  borderColor: theme.borderStrong,
                },
              ]}
              onPress={clearSafeRoute}
              activeOpacity={0.8}
            >
              <Text
                style={[
                  styles.tappedLocationCloseText,
                  { color: theme.closeBtnText },
                ]}
              >
                ×
              </Text>
            </TouchableOpacity>
          </View>

          <View style={styles.routeOptionsRow}>
            {routeOptions.map((option) => {
              const isSafest =
                option.id === 'safest' || option.label === 'Safest Route';
              const isActive = option.id === selectedRouteId;
              const accentColor = isSafest
                ? '#10B981'
                : option.riskScore > 0
                  ? '#F59E0B'
                  : '#3B82F6';
              const activeBg = isSafest
                ? 'rgba(16, 185, 129, 0.16)'
                : option.riskScore > 0
                  ? 'rgba(245, 158, 11, 0.16)'
                  : 'rgba(59, 130, 246, 0.16)';
              const distKm = (Math.max(100, option.distanceMeters) / 1000).toFixed(
                1,
              );
              const durMin = Math.max(1, Math.round(option.durationSeconds / 60));

              return (
                <TouchableOpacity
                  key={option.id}
                  style={[
                    styles.routeOptionCard,
                    {
                      backgroundColor: isActive
                        ? activeBg
                        : theme.surfaceElevated,
                      borderColor: isActive ? accentColor : theme.borderStrong,
                    },
                  ]}
                  onPress={() => handleSelectRouteOption(option.id)}
                  activeOpacity={0.85}
                >
                  <View style={styles.routeOptionTopRow}>
                    <View
                      style={[
                        styles.routeColorDot,
                        { backgroundColor: accentColor },
                      ]}
                    />
                    <Text
                      style={[
                        styles.routeOptionLabel,
                        { color: isActive ? accentColor : theme.text },
                      ]}
                      numberOfLines={1}
                    >
                      {isSafest
                        ? locale === 'bn'
                          ? '🛡️ নিরাপদ পথ'
                          : '🛡️ Safest Route'
                        : locale === 'bn'
                          ? '⚡ দ্রুততম পথ'
                          : '⚡ Fastest Route'}
                    </Text>
                  </View>

                  <Text
                    style={[styles.routeOptionMetrics, { color: theme.text }]}
                    numberOfLines={1}
                  >
                    {durMin} min · {distKm} km
                  </Text>

                  <View style={styles.routeBadgeRow}>
                    <View
                      style={[
                        styles.routeRiskBadge,
                        {
                          backgroundColor:
                            option.riskScore === 0
                              ? 'rgba(16, 185, 129, 0.18)'
                              : 'rgba(245, 158, 11, 0.18)',
                          borderColor:
                            option.riskScore === 0
                              ? 'rgba(52, 211, 153, 0.45)'
                              : 'rgba(251, 191, 36, 0.45)',
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.routeRiskBadgeText,
                          {
                            color:
                              option.riskScore === 0 ? '#34D399' : '#FBBF24',
                          },
                        ]}
                      >
                        Risk {option.riskScore}
                      </Text>
                    </View>

                    {isSafest ? (
                      <View style={styles.routeAvoidedBadge}>
                        <Text style={styles.routeAvoidedBadgeText}>
                          {hazardsAvoidedCount > 0
                            ? `${hazardsAvoidedCount} avoided`
                            : `${option.hazardsNearRoute} hazards`}
                        </Text>
                      </View>
                    ) : (
                      <View
                        style={[
                          styles.routeRiskBadge,
                          {
                            backgroundColor: theme.surface,
                            borderColor: theme.border,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.routeRiskBadgeText,
                            { color: theme.textSecondary },
                          ]}
                        >
                          {option.hazardsNearRoute} near
                        </Text>
                      </View>
                    )}
                  </View>
                </TouchableOpacity>
              );
            })}
          </View>

          <TouchableOpacity
            style={styles.routeStartBtn}
            onPress={handleStartNavigation}
            activeOpacity={0.85}
          >
            <MapUiIcon name="navigate" size={16} color="#042F2E" />
            <Text style={styles.routeStartBtnText}>
              {locale === 'bn' ? 'যাত্রা শুরু করুন' : 'Start Navigation'}
            </Text>
            <View style={styles.routeStartModePill}>
              <Text style={styles.routeStartModePillText}>
                {viewMode === 'driver_biker'
                  ? locale === 'bn'
                    ? '🏍️ ড্রাইভ'
                    : '🏍️ Drive'
                  : locale === 'bn'
                    ? '🚶 হাঁটা'
                    : '🚶 Walk'}
              </Text>
            </View>
          </TouchableOpacity>
        </View>
      )}

      {/* Active Navigation Recenter Pill (when user pans away from live GPS) */}
      {isNavigating &&
        navPannedAway &&
        !alertsSheetOpen &&
        !fullReportVisible &&
        !reportModalVisible && (
        <TouchableOpacity
          style={[
            styles.navRecenterPill,
            { backgroundColor: theme.surface },
          ]}
          onPress={handleRecenterNavigation}
          activeOpacity={0.85}
        >
          <MapUiIcon name="locate" size={16} color="#3B82F6" />
          <Text style={styles.navRecenterPillText}>
            {locale === 'bn' ? 'রিসেন্টার' : 'Recenter'}
          </Text>
        </TouchableOpacity>
      )}

      {/* Active Navigation Bottom ETA & Exit HUD */}
      {isNavigating &&
        navProgress &&
        !alertsSheetOpen &&
        !fullReportVisible &&
        !reportModalVisible && (
        <View
          style={[
            styles.navBottomCard,
            {
              backgroundColor: theme.surface,
              borderColor: navProgress.arrived ? '#10B981' : theme.borderStrong,
            },
          ]}
        >
          <View style={styles.navBottomMetricsCol}>
            <View style={styles.navBottomEtaRow}>
              <Text style={styles.navBottomEtaText}>
                {navProgress.arrived
                  ? locale === 'bn'
                    ? 'পৌঁছে গেছেন'
                    : 'Arrived'
                  : locale === 'bn'
                    ? `${navProgress.remainingMin} মিনিট`
                    : `${navProgress.remainingMin} min`}
              </Text>
              {!navProgress.arrived && (
                <Text
                  style={[
                    styles.navBottomDistText,
                    { color: theme.textSecondary },
                  ]}
                >
                  · {formatNavDist(navProgress.remainingMeters, locale)}
                </Text>
              )}
            </View>
            <View style={styles.navBottomMetaRow}>
              <Text
                style={[
                  styles.navBottomDestText,
                  { color: theme.textSecondary },
                ]}
                numberOfLines={1}
              >
                {viewMode === 'driver_biker' ? '🏍️ ' : '🚶 '}
                {routeTargetLabel}
              </Text>
            </View>
          </View>

          <TouchableOpacity
            style={styles.navExitBtn}
            onPress={handleStopNavigation}
            activeOpacity={0.85}
          >
            <Text style={styles.navExitBtnText}>
              {navProgress.arrived
                ? locale === 'bn'
                  ? 'সম্পন্ন'
                  : 'Done'
                : locale === 'bn'
                  ? 'শেষ করুন'
                  : 'Exit'}
            </Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Tapped Map Location Action Card */}
      {tappedLocation && !selectedHazard && !hasActiveRoutes && (
        <View
          style={[
            styles.tappedLocationCard,
            {
              backgroundColor: theme.surface,
              borderColor: theme.primary,
            },
          ]}
        >
          <View style={styles.tappedLocationTop}>
            <View style={styles.tappedLocationTitleGroup}>
              <Text
                style={[styles.tappedLocationTitle, { color: theme.text }]}
                numberOfLines={1}
              >
                {tappedLocation.label}
              </Text>
              <Text
                style={[
                  styles.tappedLocationMeta,
                  { color: theme.textSecondary },
                ]}
                numberOfLines={1}
              >
                {t.cityBadge} · {tappedLocation.distanceText} ·{' '}
                {tappedLocation.coordLabel}
              </Text>
            </View>
            <TouchableOpacity
              style={[
                styles.tappedLocationCloseBtn,
                {
                  backgroundColor: theme.closeBtnBg,
                  borderColor: theme.borderStrong,
                },
              ]}
              onPress={clearTappedPinOnMap}
              activeOpacity={0.8}
            >
              <Text
                style={[
                  styles.tappedLocationCloseText,
                  { color: theme.closeBtnText },
                ]}
              >
                ×
              </Text>
            </TouchableOpacity>
          </View>

          <View style={styles.tappedLocationActions}>
            <TouchableOpacity
              style={[
                styles.tappedRouteBtn,
                {
                  borderColor: theme.primary,
                  backgroundColor: theme.primarySurface,
                },
              ]}
              onPress={() =>
                handleFindSafeRoute(
                  tappedLocation.latitude,
                  tappedLocation.longitude,
                  tappedLocation.label,
                )
              }
              disabled={routeLoading}
              activeOpacity={0.85}
            >
              {routeLoading ? (
                <ActivityIndicator size="small" color={theme.primary} />
              ) : (
                <>
                  <MapUiIcon
                    name="git-branch"
                    size={16}
                    color={theme.primary}
                  />
                  <Text
                    style={[
                      styles.tappedRouteBtnText,
                      { color: theme.primary },
                    ]}
                  >
                    {t.actions.findRoute}
                  </Text>
                </>
              )}
            </TouchableOpacity>

            <TouchableOpacity
              style={[
                styles.tappedReportBtn,
                {
                  backgroundColor: '#3B82F6',
                  borderColor: '#3B82F6',
                },
              ]}
              onPress={() => {
                setReportModalVisible(true);
              }}
              activeOpacity={0.85}
            >
              <Text style={styles.tappedReportBtnText}>
                {t.actions.reportHere}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      {/* Selected Hazard Bottom Card with Photo Evidence Thumbnail */}
      {selectedHazard && (() => {
        const meta = CATEGORY_META[selectedHazard.category];
        const accent = isNighttime ? meta?.color : meta?.lightColor;
        const riskLabel =
          selectedHazard.severity === 'Critical'
            ? t.actions.highRisk
            : selectedHazard.severity === 'Medium'
              ? t.actions.mediumRisk
              : t.actions.lowRisk;
        const confirmationsCount =
          selectedHazard.confirmations ??
          (selectedHazard.status === 'crowd_verified' ? 3 : 1);
        const resolvedCount = selectedHazard.resolved_count ?? 0;
        const isCrowdVerified =
          selectedHazard.status === 'crowd_verified' ||
          confirmationsCount >= 3;
        const confirmationsText = `${confirmationsCount} ${confirmationsCount === 1 ? 'confirmation' : 'confirmations'}`;
        const isConfirming = confirmingId === selectedHazard.id;
        const isResolving = resolvingId === selectedHazard.id;
        const hasValidPhoto =
          Boolean(selectedHazard.image_url?.trim()) &&
          !failedThumbIds[selectedHazard.id];
        const distMetersFromUser = computeDistanceMeters(
          userLocation.latitude,
          userLocation.longitude,
          selectedHazard.latitude,
          selectedHazard.longitude,
        );
        const distLabel =
          distMetersFromUser < 1000
            ? `${distMetersFromUser}m`
            : `${(distMetersFromUser / 1000).toFixed(1)}km`;

        return (
          <View
            style={[
              styles.selectedCard,
              {
                backgroundColor: theme.surface,
                borderColor: theme.border,
              },
            ]}
          >
            <View style={styles.selectedCardTop}>
              <View style={styles.selectedCategoryRow}>
                <HazardCategoryIcon
                  category={selectedHazard.category}
                  color={accent || '#EF4444'}
                  size={15}
                />
                <Text
                  style={[
                    styles.selectedCategoryText,
                    { color: accent || theme.text },
                  ]}
                  numberOfLines={1}
                >
                  {locale === 'bn'
                    ? meta?.nameBn
                    : meta?.name || selectedHazard.category}
                </Text>
              </View>

              <View style={styles.selectedBadgesRow}>
                {isCrowdVerified && (
                  <View
                    style={[
                      styles.verifiedPill,
                      {
                        backgroundColor: theme.verifiedBg,
                        borderColor: theme.verifiedBorder,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.verifiedPillText,
                        { color: theme.verifiedText },
                      ]}
                    >
                      {t.actions.crowdVerified}
                    </Text>
                  </View>
                )}
                <View
                  style={[
                    styles.riskPill,
                    {
                      backgroundColor: theme.riskBg,
                      borderColor: theme.riskBorder,
                    },
                  ]}
                >
                  <Text style={[styles.riskPillText, { color: theme.riskText }]}>
                    {riskLabel}
                  </Text>
                </View>
                <TouchableOpacity
                  style={[
                    styles.selectedCloseBtn,
                    { backgroundColor: theme.closeBtnBg },
                  ]}
                  onPress={() => {
                    setSelectedHazardId(null);
                  }}
                  activeOpacity={0.8}
                >
                  <Text
                    style={[
                      styles.selectedCloseText,
                      { color: theme.closeBtnText },
                    ]}
                  >
                    ×
                  </Text>
                </TouchableOpacity>
              </View>
            </View>

            <View style={styles.selectedBodyRow}>
              <View style={styles.selectedTextCol}>
                <Text
                  style={[styles.selectedTitle, { color: theme.text }]}
                  numberOfLines={1}
                >
                  {selectedHazard.landmark_context || meta?.name}
                </Text>
                <Text
                  style={[styles.selectedMeta, { color: theme.textSecondary }]}
                  numberOfLines={1}
                >
                  {t.cityBadge} · {confirmationsText}
                  {selectedHazard.sub_tag ? ` · ${selectedHazard.sub_tag}` : ''}
                </Text>
              </View>

              {hasValidPhoto && selectedHazard.image_url && (
                <View
                  style={[
                    styles.evidenceThumbWrap,
                    { borderColor: theme.borderStrong },
                  ]}
                >
                  <Image
                    source={{ uri: selectedHazard.image_url }}
                    style={styles.evidenceThumbnail}
                    resizeMode="cover"
                    onError={() =>
                      setFailedThumbIds((prev) => ({
                        ...prev,
                        [selectedHazard.id]: true,
                      }))
                    }
                  />
                  <View style={styles.evidenceBadge}>
                    <Text style={styles.evidenceBadgeText}>
                      {locale === 'bn' ? '📷 প্রমাণ' : '📷 Photo'}
                    </Text>
                  </View>
                </View>
              )}
            </View>

            <View
              style={[
                styles.distanceNoticeBar,
                {
                  backgroundColor: demoMode
                    ? theme.primarySurface
                    : distMetersFromUser <= 150
                      ? theme.verifiedBg
                      : theme.noticeBg,
                  borderColor: demoMode
                    ? theme.primary
                    : distMetersFromUser <= 150
                      ? theme.verifiedBorder
                      : theme.noticeBorder,
                },
              ]}
            >
              <MapUiIcon
                name="location"
                size={14}
                color={
                  demoMode
                    ? theme.primaryText
                    : distMetersFromUser <= 150
                      ? theme.verifiedText
                      : theme.noticeText
                }
              />
              <Text
                style={[
                  styles.distanceNoticeText,
                  {
                    color: demoMode
                      ? theme.primaryText
                      : distMetersFromUser <= 150
                        ? theme.verifiedText
                        : theme.noticeText,
                  },
                ]}
                numberOfLines={1}
              >
                {demoMode
                  ? locale === 'bn'
                    ? `🧪 ডেমো বাইপাস সক্রিয় (${distLabel} দূরে)${isUserTrusted ? ' · 2x' : ''}`
                    : `🧪 Demo Bypass Active (${distLabel} ${t.actions.away})${isUserTrusted ? ' · 2x' : ''}`
                  : distMetersFromUser <= 150
                    ? locale === 'bn'
                      ? `✅ ১৫০ মিটারের মধ্যে (${distLabel}) — ভোট চালু`
                      : `✅ Within 150m (${distLabel}) — Voting unlocked`
                    : locale === 'bn'
                      ? `🔒 ভোট দিতে ১৫০মি এর মধ্যে থাকুন (${distLabel} দূরে)`
                      : `🔒 Move within 150m to vote (${distLabel} ${t.actions.away})`}
              </Text>
            </View>

            <View style={styles.selectedActionsRow}>
              <TouchableOpacity
                style={[
                  styles.tappedRouteBtn,
                  {
                    borderColor: theme.primary,
                    backgroundColor: theme.primarySurface,
                  },
                ]}
                onPress={() =>
                  handleFindSafeRoute(
                    selectedHazard.latitude,
                    selectedHazard.longitude,
                    selectedHazard.landmark_context || meta?.name || 'Hazard',
                  )
                }
                disabled={routeLoading}
                activeOpacity={0.85}
              >
                {routeLoading ? (
                  <ActivityIndicator size="small" color={theme.primary} />
                ) : (
                  <>
                    <MapUiIcon
                      name="git-branch"
                      size={15}
                      color={theme.primary}
                    />
                    <Text
                      style={[
                        styles.tappedRouteBtnText,
                        { color: theme.primary },
                      ]}
                      numberOfLines={1}
                    >
                      {t.actions.findRoute}
                    </Text>
                  </>
                )}
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.confirmCardBtn,
                  {
                    backgroundColor: theme.verifiedBg,
                    borderColor: theme.verifiedBorder,
                    opacity: !demoMode && distMetersFromUser > 150 ? 0.48 : 1,
                  },
                ]}
                onPress={() => handleConfirmHazard(selectedHazard)}
                disabled={isConfirming}
                activeOpacity={0.85}
              >
                {isConfirming ? (
                  <ActivityIndicator size="small" color={theme.verifiedText} />
                ) : (
                  <Text
                    style={[
                      styles.confirmCardBtnText,
                      { color: theme.verifiedText },
                    ]}
                    numberOfLines={1}
                  >
                    👍 {t.actions.confirmHazard} ({confirmationsCount})
                  </Text>
                )}
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.resolveCardBtn,
                  {
                    backgroundColor: theme.surfaceElevated,
                    borderColor: theme.borderStrong,
                    opacity: !demoMode && distMetersFromUser > 150 ? 0.48 : 1,
                  },
                ]}
                onPress={() => handleResolveHazard(selectedHazard)}
                disabled={isResolving}
                activeOpacity={0.85}
              >
                {isResolving ? (
                  <ActivityIndicator size="small" color={theme.text} />
                ) : (
                  <Text
                    style={[styles.resolveCardBtnText, { color: theme.text }]}
                    numberOfLines={1}
                  >
                    ✅ {t.actions.markCleared}
                    {resolvedCount > 0 ? ` (${resolvedCount})` : ''}
                  </Text>
                )}
              </TouchableOpacity>
            </View>

            <TouchableOpacity
              style={[
                styles.tappedRouteBtn,
                {
                  marginTop: 6,
                  borderColor: theme.borderStrong,
                  backgroundColor: theme.surfaceElevated,
                },
              ]}
              onPress={() => setDetailsHazardId(selectedHazard.id)}
              activeOpacity={0.85}
            >
              <Text
                style={[styles.tappedRouteBtnText, { color: theme.text }]}
                numberOfLines={1}
              >
                {selectedHazard.category === 'unsafe_footbridge'
                  ? locale === 'bn'
                    ? '🌉 বিস্তারিত ও ফুটব্রিজ বনাম জেব্রা তুলনা'
                    : '🌉 View Details & Compare Crossing'
                  : locale === 'bn'
                    ? 'বিস্তারিত দেখুন'
                    : 'View details'}
              </Text>
            </TouchableOpacity>
          </View>
        );
      })()}

      <AlertsModal
        visible={alertsSheetOpen}
        onClose={() => setAlertsSheetOpen(false)}
        hazards={filteredHazards.map((h) => ({
          ...h,
          image_url: h.image_url ?? undefined,
        }))}
        userLocation={userLocation}
        isDarkMode={isNighttime}
        language={locale}
        onSelectHazard={(hazard) => {
          clearSafeRoute();
          setSelectedHazardId(hazard.id);
          setDetailsHazardId(hazard.id);
          // Close AlertsModal right after HazardDetailsScreen fades in so there is zero flash/jerk
          setTimeout(() => setAlertsSheetOpen(false), 140);
        }}
        onOpenReport={() => {
          setFullReportDraft(null);
          setFullReportVisible(true);
          setTimeout(() => setAlertsSheetOpen(false), 140);
        }}
      />

      <HazardDetailsScreen
        visible={Boolean(detailsHazardId)}
        hazard={hazards.find((h) => h.id === detailsHazardId) ?? null}
        userLocation={userLocation}
        isTestMode={demoMode}
        isDark={isNighttime}
        language={locale}
        confirming={Boolean(detailsHazardId && confirmingId === detailsHazardId)}
        resolving={Boolean(detailsHazardId && resolvingId === detailsHazardId)}
        routeLoading={routeLoading}
        onClose={() => setDetailsHazardId(null)}
        onOpenAlerts={() => {
          setAlertsSheetOpen(true);
          loadHazards();
        }}
        onOpenReport={() => {
          setFullReportDraft(null);
          setFullReportVisible(true);
        }}
        onConfirm={handleConfirmHazard}
        onResolve={handleResolveHazard}
        onFindSafeRoute={(h) =>
          handleFindSafeRoute(
            h.latitude,
            h.longitude,
            h.landmark_context || CATEGORY_META[h.category]?.name || 'Hazard',
          )
        }
        onRouteToCoords={(lat, lng, label) =>
          handleFindSafeRoute(lat, lng, label)
        }
        onFocusOnMap={(h) => {
          setSelectedHazardId(h.id);
          webViewRef.current?.injectJavaScript(
            `window.focusHazard && window.focusHazard(${h.latitude}, ${h.longitude}); true;`,
          );
        }}
      />

      {/* Universal Bottom 3-Tab Navigation Bar — ALWAYS pinned above Map, Alerts & Report */}
      <BottomNavBar
        activeTab={activeTab}
        isDark={isNighttime}
        language={locale}
        positionAbsolute
        onPressMap={() => {
          setAlertsSheetOpen(false);
          setFullReportVisible(false);
          setReportModalVisible(false);
        }}
        onPressAlerts={() => {
          setFullReportVisible(false);
          setReportModalVisible(false);
          setAlertsSheetOpen(true);
          loadHazards();
        }}
        onPressReport={() => {
          setAlertsSheetOpen(false);
          setReportModalVisible(false);
          setFullReportDraft(null);
          setFullReportVisible(true);
        }}
      />

      <FilterModal
        visible={filterModalOpen}
        onClose={() => setFilterModalOpen(false)}
        filters={hazardFilters}
        onApply={(nextFilters) => setHazardFilters(nextFilters)}
        viewMode={viewMode}
        onChangeViewMode={(nextMode) => {
          setViewMode(nextMode);
          if (nextMode === 'driver_biker') setDriverBypassDismissed(false);
        }}
        categoryFilter={categoryFilter}
        onChangeCategoryFilter={(nextCat) => setCategoryFilter(nextCat)}
        isDark={isNighttime}
        language={locale}
      />

      <QuickReportModal
        visible={reportModalVisible}
        currentLocation={mapCenter}
        initialCoords={
          tappedLocation
            ? {
                latitude: tappedLocation.latitude,
                longitude: tappedLocation.longitude,
              }
            : null
        }
        locationLabel={tappedLocation?.label ?? null}
        distanceText={tappedLocation?.distanceText ?? null}
        onClose={() => {
          setReportModalVisible(false);
        }}
        onOpenFullReport={(draft) => {
          setFullReportDraft(draft);
          setFullReportVisible(true);
          setTimeout(() => setReportModalVisible(false), 120);
        }}
        onSubmitHazard={handleSubmitHazard}
        isDark={isNighttime}
        language={locale}
      />

      <FullReportScreen
        visible={fullReportVisible}
        userLocation={userLocation}
        initialCoords={
          tappedLocation
            ? {
                latitude: tappedLocation.latitude,
                longitude: tappedLocation.longitude,
              }
            : null
        }
        initialLabel={tappedLocation?.label ?? null}
        draft={fullReportDraft}
        isDark={isNighttime}
        language={locale}
        onClose={() => {
          setFullReportVisible(false);
          setFullReportDraft(null);
        }}
        onOpenAlerts={() => {
          setAlertsSheetOpen(true);
          loadHazards();
        }}
        onSubmitHazard={handleSubmitHazard}
      />

      <AuthModal
        visible={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        onAuthSuccess={handleAuthSuccess}
        isDark={isNighttime}
        language={locale}
      />

      <ProfileModal
        visible={profileModalOpen}
        onClose={() => setProfileModalOpen(false)}
        user={
          currentUser
            ? {
                ...currentUser,
                trust_score: Math.max(
                  currentUser.trust_score,
                  deviceTrust.trust_score,
                ),
                is_trusted:
                  currentUser.is_trusted || deviceTrust.is_trusted,
              }
            : {
                trust_score: deviceTrust.trust_score,
                is_trusted: deviceTrust.is_trusted,
              }
        }
        totalReportsCount={userReportsCount}
        onSignOut={() => setCurrentUser(null)}
        isTestMode={demoMode}
        onTestBoostTrust={() => {
          setDeviceTrust((prev) => {
            const nextScore = Math.min(100, prev.trust_score + 15);
            return {
              ...prev,
              trust_score: nextScore,
              is_trusted: nextScore >= 50,
            };
          });
          setCurrentUser((prev) => {
            if (!prev) return prev;
            const nextScore = Math.min(100, Math.max(prev.trust_score, deviceTrust.trust_score) + 15);
            return {
              ...prev,
              trust_score: nextScore,
              is_trusted: nextScore >= 50,
            };
          });
        }}
        onTestResetTrust={() => {
          setDeviceTrust({ trust_score: 10, is_trusted: false, spam_strikes: 0 });
          setCurrentUser((prev) =>
            prev ? { ...prev, trust_score: 10, is_trusted: false } : prev,
          );
        }}
        isDark={isNighttime}
        language={locale}
      />
      <AppDialog
        visible={Boolean(dialogConfig)}
        config={dialogConfig}
        onDismiss={() => setDialogConfig(null)}
        isDark={isNighttime}
      />
    </View>
  );
}
