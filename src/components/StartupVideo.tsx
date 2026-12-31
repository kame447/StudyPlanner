import { useCallback, useEffect, useRef, useState, type PropsWithChildren } from 'react';

import { systemPrefersReducedMotion, subscribeMotion } from '../lib/motionPreference';
import type { StartupIntroOutcome } from '../lib/startupTiming';

const MEDIA_WAIT_LIMIT_MS = 4_000;
export type StartupVideoOutcome = StartupIntroOutcome;
const isHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';
// The startup clip is separate from in-app UI effects; keep the OS accessibility opt-out.
const reducedMotion = systemPrefersReducedMotion;

/** Owns media outcomes, never application readiness. Hidden playback is paused, not completed. */
export function StartupVideo({ src, poster, canSkip = false, onComplete, children }: PropsWithChildren<{
  src: string; poster: string; canSkip?: boolean; onComplete?: (reason: StartupVideoOutcome) => boolean | void;
}>) {
  const [initialReducedMotion] = useState(reducedMotion);
  const [outcome, setOutcome] = useState<StartupVideoOutcome | null>(initialReducedMotion ? 'reduced-motion' : null);
  const outcomeNow = useRef(outcome);
  const reportOutcome = useRef(onComplete);
  reportOutcome.current = onComplete;
  const [hasBeenVisible, setHasBeenVisible] = useState(() => !isHidden());
  const [playingSrc, setPlayingSrc] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const retryPlayback = useRef<(() => void) | null>(null);
  const waitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const watching = useRef(false);
  const lastProgress = useRef(0);
  const skipAllowed = useRef(canSkip);
  skipAllowed.current = canSkip;
  const clearWait = useCallback(() => {
    if (waitTimer.current !== null) clearTimeout(waitTimer.current);
    waitTimer.current = null;
  }, []);
  const finish = useCallback((reason: StartupVideoOutcome) => {
    if (outcomeNow.current || reportOutcome.current?.(reason) === false) return;
    outcomeNow.current = reason;
    watching.current = false;
    clearWait();
    setOutcome(reason);
  }, [clearWait]);
  const progressed = useCallback(() => {
    const time = videoRef.current?.currentTime ?? 0;
    if (!(time > lastProgress.current)) return false;
    lastProgress.current = time;
    return true;
  }, []);
  const allowMediaWait = useCallback(function scheduleWait() {
    if (!watching.current || waitTimer.current !== null) return;
    waitTimer.current = setTimeout(() => {
      waitTimer.current = null;
      if (!watching.current || isHidden()) return;
      // A timer can run before a queued timeupdate. Trust the media clock.
      if (progressed()) scheduleWait();
      else finish('stalled');
    }, MEDIA_WAIT_LIMIT_MS);
  }, [finish, progressed]);
  const observeProgress = useCallback(() => {
    if (!watching.current) return;
    if (progressed()) clearWait();
    allowMediaWait();
  }, [allowMediaWait, clearWait, progressed]);
  const showPlayback = (playingEvent: boolean) => {
    const video = videoRef.current;
    if (watching.current && !outcomeNow.current && !isHidden() && video && !video.paused && !video.ended
      && (playingEvent || video.currentTime > 0)) setPlayingSrc(src);
  };
  const skip = useCallback(() => { if (skipAllowed.current) finish('skipped'); }, [finish]);

  useEffect(() => { if (initialReducedMotion) reportOutcome.current?.('reduced-motion'); }, [initialReducedMotion]);
  useEffect(() => {
    const page = typeof document !== 'undefined' ? document : undefined;
    const onMotion = () => { if (reducedMotion()) finish('reduced-motion'); };
    const onVisible = () => { if (!isHidden()) setHasBeenVisible(true); };
    const stopMotion = subscribeMotion(onMotion);
    page?.addEventListener('visibilitychange', onVisible);
    return () => { stopMotion(); page?.removeEventListener('visibilitychange', onVisible); };
  }, [finish]);

  useEffect(() => {
    const video = videoRef.current;
    if (outcome || !hasBeenVisible || !video) return;
    let active = true;
    let attempt = 0;
    let retries = 0;
    let retriedWhenReady = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    const clearRetry = () => {
      if (retryTimer !== null) clearTimeout(retryTimer);
      retryTimer = null;
    };
    const onPlaybackFailure = (error: unknown, currentAttempt: number) => {
      if (!active || currentAttempt !== attempt || isHidden() || outcomeNow.current) return;
      if (video.paused) setPlayingSrc(null);
      if (error && typeof error === 'object' && 'name' in error && error.name === 'NotAllowedError') {
        // Never turn an automatic intro into a manual-play gate. A transient
        // startup denial gets bounded automatic retries; persistent denial uses
        // the existing media-wait limit rather than trapping application startup.
        if (retries < 3 && retryTimer === null) {
          retryTimer = setTimeout(() => { retryTimer = null; play(); }, 250 * 2 ** retries++);
        }
      } else finish('autoplay-blocked');
    };
    const play = () => {
      if (!active || outcomeNow.current || isHidden()) return;
      clearRetry();
      const currentAttempt = ++attempt;
      if (video.paused) setPlayingSrc(null);
      watching.current = true;
      lastProgress.current = video.currentTime || 0;
      allowMediaWait();
      video.muted = true;
      if (video.getAttribute('src') !== src) video.setAttribute('src', src);
      try {
        void video.play()?.catch(error => onPlaybackFailure(error, currentAttempt));
      } catch (error) { onPlaybackFailure(error, currentAttempt); }
    };
    const onVisibility = () => {
      if (isHidden()) {
        ++attempt;
        setPlayingSrc(null);
        clearRetry();
        watching.current = false;
        clearWait();
        video.pause();
      } else play();
    };
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
    retryPlayback.current = () => {
      if (retriedWhenReady || isHidden()) return;
      retriedWhenReady = true;
      play();
    };
    play();
    return () => {
      retryPlayback.current = null;
      clearRetry();
      active = false; ++attempt;
      watching.current = false;
      clearWait();
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
      video.pause(); video.removeAttribute('src'); video.load();
    };
  }, [allowMediaWait, clearWait, finish, hasBeenVisible, outcome, src]);

  if (outcome || !hasBeenVisible) return <>{children}</>;
  return <button type="button" className="startup-video" disabled={!canSkip}
    aria-label={canSkip ? '起動アニメーションをスキップ' : '起動アニメーション'}
    style={!canSkip ? { opacity: 1, cursor: 'default' } : undefined}
    onClick={skip} onKeyDown={event => { if (event.key === 'Escape' && skipAllowed.current) { event.preventDefault(); skip(); } }}>
    <img src={poster} alt="" aria-hidden="true" className="startup-video__poster" />
    <video ref={videoRef} src={src} poster={poster} className="startup-video__media"
      data-playback-visible={playingSrc === src}
      autoPlay muted playsInline preload="auto" aria-hidden="true" tabIndex={-1}
      onCanPlay={() => { if (videoRef.current?.paused) retryPlayback.current?.(); }}
      onEnded={() => finish('ended')} onError={() => finish('media-error')}
      onPlaying={() => { showPlayback(true); observeProgress(); }}
      onTimeUpdate={() => { showPlayback(false); observeProgress(); }} onWaiting={allowMediaWait} onStalled={allowMediaWait}
      onPause={() => { setPlayingSrc(null); allowMediaWait(); }} />
    {canSkip ? <span className="startup-video__hint" aria-hidden="true">タップしてスキップ</span> : null}
  </button>;
}
