import type {
  KeyframeProperty,
  TimelineKeyframe,
  TimelineState,
  TimelineTrack,
} from '../types';

export interface EvaluatedTimelineValues {
  entities: Map<string, Partial<Record<KeyframeProperty, number>>>;
  cameras: Map<string, Partial<Record<KeyframeProperty, number>>>;
  environment: Partial<Record<KeyframeProperty, number>>;
}

function interpolateValue(
  k0: TimelineKeyframe,
  k1: TimelineKeyframe,
  time: number,
): number {
  if (time <= k0.time || k1.time === k0.time) return k0.value;
  if (time >= k1.time) return k1.value;
  if (k0.easing === 'step') return k0.value;

  const t = (time - k0.time) / (k1.time - k0.time);
  if (k0.easing === 'smooth') {
    const s = t * t * (3 - 2 * t);
    return k0.value + (k1.value - k0.value) * s;
  }
  return k0.value + (k1.value - k0.value) * t;
}

export function evaluateTrackAtTime(track: TimelineTrack, time: number): number | null {
  const kf = track.keyframes;
  if (kf.length === 0) return null;
  if (kf.length === 1 || time <= kf[0].time) return kf[0].value;
  const last = kf[kf.length - 1];
  if (time >= last.time) return last.value;

  for (let i = 0; i < kf.length - 1; i++) {
    if (time >= kf[i].time && time <= kf[i + 1].time) {
      return interpolateValue(kf[i], kf[i + 1], time);
    }
  }
  return last.value;
}

export function evaluateTimeline(state: TimelineState, time: number): EvaluatedTimelineValues {
  const clamped = Math.max(0, Math.min(time, state.duration));
  const entities = new Map<string, Partial<Record<KeyframeProperty, number>>>();
  const cameras = new Map<string, Partial<Record<KeyframeProperty, number>>>();
  const environment: Partial<Record<KeyframeProperty, number>> = {};

  for (const track of state.tracks) {
    const val = evaluateTrackAtTime(track, clamped);
    if (val === null) continue;

    if (track.targetType === 'entity') {
      let bag = entities.get(track.targetId);
      if (!bag) {
        bag = {};
        entities.set(track.targetId, bag);
      }
      bag[track.property] = val;
    } else if (track.targetType === 'camera') {
      let bag = cameras.get(track.targetId);
      if (!bag) {
        bag = {};
        cameras.set(track.targetId, bag);
      }
      bag[track.property] = val;
    } else if (track.targetType === 'environment') {
      environment[track.property] = val;
    }
  }

  return { entities, cameras, environment };
}

export function upsertKeyframe(
  state: TimelineState,
  params: {
    targetType: TimelineTrack['targetType'];
    targetId: string;
    property: KeyframeProperty;
    label: string;
    time: number;
    value: number;
    easing?: TimelineKeyframe['easing'];
  },
): TimelineState {
  const next = structuredClone(state);
  const roundedTime = Math.round(Math.max(0, Math.min(params.time, next.duration)) * 1000) / 1000;

  let track = next.tracks.find(
    (t) =>
      t.targetType === params.targetType &&
      t.targetId === params.targetId &&
      t.property === params.property,
  );

  if (!track) {
    track = {
      id: `trk_${params.targetType}_${params.targetId}_${params.property}`,
      targetType: params.targetType,
      targetId: params.targetId,
      property: params.property,
      label: params.label,
      keyframes: [],
    };
    next.tracks.push(track);
  }

  const existingIdx = track.keyframes.findIndex((k) => Math.abs(k.time - roundedTime) < 0.015);
  if (existingIdx >= 0) {
    track.keyframes[existingIdx].value = params.value;
    if (params.easing) track.keyframes[existingIdx].easing = params.easing;
  } else {
    track.keyframes.push({
      id: `kf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      time: roundedTime,
      value: params.value,
      easing: params.easing ?? 'smooth',
    });
    track.keyframes.sort((a, b) => a.time - b.time);
  }

  return next;
}

export function removeKeyframe(state: TimelineState, trackId: string, keyframeId: string): TimelineState {
  const next = structuredClone(state);
  const track = next.tracks.find((t) => t.id === trackId);
  if (!track) return next;
  track.keyframes = track.keyframes.filter((k) => k.id !== keyframeId);
  next.tracks = next.tracks.filter((t) => t.keyframes.length > 0);
  return next;
}
