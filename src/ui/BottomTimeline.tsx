import {
  Camera,
  KeyRound,
  Pause,
  Play,
  SkipBack,
  StepBack,
  StepForward,
  Trash2,
} from 'lucide-react';
import type { DirectorCamera, TimelineState, WorldEntity } from '../core/types';

interface BottomTimelineProps {
  timeline: TimelineState;
  playheadTime: number;
  isPlaying: boolean;
  onTogglePlay: () => void;
  onScrub: (time: number) => void;
  onStepFrame: (dir: -1 | 1) => void;
  onChangeDuration: (duration: number) => void;
  selectedEntity: WorldEntity | null;
  activeDirectorCamera: DirectorCamera | null;
  onKeyframeSelectedEntity: () => void;
  onKeyframeActiveCamera: () => void;
  onKeyframeSunElevation: () => void;
  onDeleteKeyframe: (trackId: string, keyframeId: string) => void;
}

function formatTimecode(sec: number): string {
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${String(mins).padStart(2, '0')}:${rem.toFixed(2).padStart(5, '0')}`;
}

export function BottomTimeline(props: BottomTimelineProps) {
  const {
    timeline,
    playheadTime,
    isPlaying,
    onTogglePlay,
    onScrub,
    onStepFrame,
    onChangeDuration,
    selectedEntity,
    activeDirectorCamera,
    onKeyframeSelectedEntity,
    onKeyframeActiveCamera,
    onKeyframeSunElevation,
    onDeleteKeyframe,
  } = props;

  const pct =
    timeline.duration > 0 ? Math.min(100, Math.max(0, (playheadTime / timeline.duration) * 100)) : 0;

  return (
    <section
      aria-label="Animation and Camera Timeline"
      className="h-44 shrink-0 bg-[#12151b] border-t border-white/[0.08] flex flex-col select-none"
    >
      {/* Transport & Keyframe Bar */}
      <div className="h-9 shrink-0 px-3 border-b border-white/[0.06] flex items-center justify-between gap-3 bg-[#0e1116]">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => onScrub(0)}
            aria-label="Jump to start"
            className="p-1.5 rounded text-neutral-300 hover:text-white hover:bg-white/10"
          >
            <SkipBack className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onStepFrame(-1)}
            aria-label="Previous frame"
            className="p-1.5 rounded text-neutral-300 hover:text-white hover:bg-white/10"
          >
            <StepBack className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onTogglePlay}
            aria-label={isPlaying ? 'Pause timeline' : 'Play timeline'}
            className={`px-2.5 py-1 rounded text-xs font-medium flex items-center gap-1 ${
              isPlaying
                ? 'bg-amber-600 text-white'
                : 'bg-blue-600 hover:bg-blue-500 text-white'
            }`}
          >
            {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            <span>{isPlaying ? 'Pause' : 'Play'}</span>
          </button>
          <button
            type="button"
            onClick={() => onStepFrame(1)}
            aria-label="Next frame"
            className="p-1.5 rounded text-neutral-300 hover:text-white hover:bg-white/10"
          >
            <StepForward className="w-3.5 h-3.5" />
          </button>

          <span className="ml-2 text-xs font-mono-tabular text-neutral-200">
            {formatTimecode(playheadTime)} / {formatTimecode(timeline.duration)}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onKeyframeSelectedEntity}
            disabled={!selectedEntity}
            className="px-2 py-1 rounded text-[11px] font-medium bg-[#1a1f28] hover:bg-[#242b38] text-neutral-200 border border-white/[0.08] disabled:opacity-35 disabled:pointer-events-none flex items-center gap-1 whitespace-nowrap"
          >
            <KeyRound className="w-3 h-3 text-blue-400" />
            <span>Key Object</span>
          </button>

          <button
            type="button"
            onClick={onKeyframeActiveCamera}
            disabled={!activeDirectorCamera}
            className="px-2 py-1 rounded text-[11px] font-medium bg-[#1a1f28] hover:bg-[#242b38] text-neutral-200 border border-white/[0.08] disabled:opacity-35 disabled:pointer-events-none flex items-center gap-1 whitespace-nowrap"
          >
            <Camera className="w-3 h-3 text-amber-400" />
            <span>Key Camera</span>
          </button>

          <button
            type="button"
            onClick={onKeyframeSunElevation}
            className="px-2 py-1 rounded text-[11px] font-medium bg-[#1a1f28] hover:bg-[#242b38] text-neutral-200 border border-white/[0.08] flex items-center gap-1 whitespace-nowrap"
          >
            <KeyRound className="w-3 h-3 text-emerald-400" />
            <span>Key Sun</span>
          </button>

          <label className="flex items-center gap-1.5 text-[11px] text-neutral-400">
            <span>Duration (s)</span>
            <input
              type="number"
              min={1}
              max={120}
              step={1}
              value={timeline.duration}
              onChange={(e) => onChangeDuration(Math.max(1, Number(e.target.value) || 10))}
              className="w-14 bg-[#0d0f13] border border-white/[0.08] rounded px-1.5 py-0.5 text-[11px] font-mono-tabular text-neutral-100"
            />
          </label>
        </div>
      </div>

      {/* Playhead Scrubber */}
      <div className="px-3 py-1.5 border-b border-white/[0.06] flex items-center gap-3 bg-[#101319]">
        <span className="w-52 shrink-0 text-[11px] font-mono-tabular text-neutral-400">
          {timeline.fps} FPS · {timeline.tracks.length} tracks
        </span>
        <div className="flex-1 relative flex items-center">
          <label htmlFor="timeline-scrubber" className="sr-only">
            Timeline Playhead Scrubber
          </label>
          <input
            id="timeline-scrubber"
            type="range"
            min={0}
            max={timeline.duration}
            step={1 / timeline.fps}
            value={playheadTime}
            onChange={(e) => onScrub(parseFloat(e.target.value))}
            className="w-full accent-blue-500 cursor-pointer"
          />
        </div>
      </div>

      {/* Keyframe Track List */}
      <div className="flex-1 overflow-y-auto divide-y divide-white/[0.04]">
        {timeline.tracks.length === 0 ? (
          <div className="h-full flex items-center justify-center text-xs text-neutral-500 px-4 text-center">
            No animation tracks yet. Select an object or Director Camera and click Key Object / Key Camera to record keyframes.
          </div>
        ) : (
          timeline.tracks.map((track) => (
            <div key={track.id} className="flex items-center px-3 py-1.5 gap-3 hover:bg-white/[0.02]">
              <div
                className="w-52 shrink-0 truncate text-[11px] text-neutral-300 font-mono-tabular"
                title={track.label}
              >
                {track.label}
              </div>
              <div className="flex-1 h-5 bg-[#0c0e12] rounded relative border border-white/[0.05]">
                {/* Current playhead line */}
                <div
                  className="absolute top-0 bottom-0 w-px bg-blue-500/70 pointer-events-none"
                  style={{ left: `${pct}%` }}
                />
                {track.keyframes.map((kf) => {
                  const leftPct =
                    timeline.duration > 0
                      ? Math.min(100, Math.max(0, (kf.time / timeline.duration) * 100))
                      : 0;
                  return (
                    <div
                      key={kf.id}
                      className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 group flex items-center"
                      style={{ left: `${leftPct}%` }}
                    >
                      <button
                        type="button"
                        onClick={() => onScrub(kf.time)}
                        title={`${kf.time.toFixed(2)}s = ${kf.value.toFixed(2)} (click to jump)`}
                        aria-label={`Jump to keyframe at ${kf.time.toFixed(2)} seconds`}
                        className="w-2.5 h-2.5 rotate-45 bg-amber-400 hover:bg-amber-300 border border-black/60"
                      />
                      <button
                        type="button"
                        onClick={() => onDeleteKeyframe(track.id, kf.id)}
                        aria-label={`Delete keyframe at ${kf.time.toFixed(2)}s`}
                        className="hidden group-hover:flex ml-1 p-0.5 rounded bg-red-900/90 text-white"
                      >
                        <Trash2 className="w-2.5 h-2.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </div>
    </section>
  );
}
