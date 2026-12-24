/* eslint-disable @next/next/no-img-element */
import React, { useCallback, useLayoutEffect, useRef, useState } from "react";
import PowerIndicator from "@components/PowerIndicator";
import { useSelector } from "react-redux";
import { AppStateSlice } from "@components/AppStateSlice";
import ParseUtils from "@src/ParseUtils";

type MjpegImageProps = {
  /** Your MJPEG endpoint, e.g. "/video/" */
  src: string;
  /** Periodic refresh to unstick silent stalls (ms). Set 0 to disable. */
  refreshMs?: number;
  /** First retry delay after an error (ms). */
  initialBackoff?: number;
  /** Max retry delay after exponential backoff (ms). */
  maxBackoff?: number;
  videoSize?: VIDEO_SIZE;
};

export enum VIDEO_SIZE {
  SMALL = "small",
  MEDIUM = "medium",
  LARGE = "large"
}

/** How long to wait for the first picture before starting over (ms). */
const FIRST_PICTURE_TIMEOUT_MS = 15_000;
/** How long the check for the reason waits for an answer (ms). */
const CHECK_TIMEOUT_MS = 8_000;

type LastFrame = { canvas: HTMLCanvasElement; pausedAt: Date };

/** The picture each stream showed when it was last stopped, by src. Shown while the stream reconnects. */
const lastFrames = new Map<string, LastFrame>();

const saveLastFrame = (src: string, video: HTMLImageElement) => {
  if (!video.naturalWidth) return;
  const canvas = document.createElement("canvas");
  canvas.width = video.naturalWidth;
  canvas.height = video.naturalHeight;
  canvas.getContext("2d")?.drawImage(video, 0, 0);
  lastFrames.set(src, { canvas, pausedAt: new Date() });
};

/**
 * The stream's <img>, created on first use inside the given iframe. Browsers keep downloading a stream after its
 * <img> is removed from the page, and Safari does so even if its src is cleared. Removing the iframe that
 * the <img> belongs to ends the download everywhere.
 */
const getVideo = (frame: HTMLIFrameElement | null): HTMLImageElement | null => {
  const frameDocument = frame?.contentDocument;
  if (!frameDocument?.body) return null;
  const existing = frameDocument.querySelector("img");
  if (existing) return existing;
  const video = frameDocument.createElement("img");
  video.alt = "";
  video.style.cssText = "display: block; width: 100vw; height: 100vh; object-fit: contain;";
  frameDocument.body.style.margin = "0";
  frameDocument.body.append(video);
  return video;
};

/** Why no picture comes, for the user. An <img> doesn't tell, so this asks for the stream once more. */
const findProblem = async (src: string): Promise<string> => {
  const abort = new AbortController();
  let isTooSlow = false;
  const timer = window.setTimeout(() => {
    isTooSlow = true;
    abort.abort();
  }, CHECK_TIMEOUT_MS);
  try {
    const { ok, status } = await fetch(src, { cache: "no-store", signal: abort.signal });
    if (ok) return "The camera is connected but sends no picture.";
    if (status === 502 || status === 504) return `The camera can't be reached (error ${status}).`;
    return `The video address answers with error ${status}.`;
  } catch {
    return isTooSlow ? "The camera doesn't answer." : "Bobik can't be reached.";
  } finally {
    window.clearTimeout(timer);
    abort.abort(); // the stream would go on otherwise
  }
};

const MjpegImage: React.FC<MjpegImageProps> = ({
  src,
  refreshMs = 60_000,
  initialBackoff = 1_000,
  maxBackoff = 15_000,
  videoSize: VideoSize
}) => {
  const [isLive, setIsLive] = useState<boolean>(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [aspectRatio, setAspectRatio] = useState<string | undefined>(undefined);
  const [lastFrame] = useState<LastFrame | undefined>(() => lastFrames.get(src));
  const backoffRef = useRef<number>(initialBackoff);
  const timerRef = useRef<number | null>(null);
  const retryTimerRef = useRef<number | undefined>(undefined);
  const firstPictureTimerRef = useRef<number | undefined>(undefined);
  const runningRef = useRef<boolean>(false);
  const hasLiveFrameRef = useRef<boolean>(false);
  const [videoSize, setVideoSize] = useState<VIDEO_SIZE>(VideoSize ?? VIDEO_SIZE.LARGE);
  const overlayRef = useRef<HTMLDivElement>(null);
  const videoFrameRef = useRef<HTMLIFrameElement>(null);
  const lastFrameRef = useRef<HTMLCanvasElement>(null);
  const videoEnclosureRef = useRef<HTMLDivElement>(null);
  const alarmStatusIndicatorRef = useRef<HTMLDivElement>(null);
  const fullscreenButtonRef = useRef<HTMLDivElement>(null);
  const isArmed = useSelector(function (state: AppStateSlice) { 
        return state.appState.status?.armStatus === "ARMED"
    });

  const stopTimer = useCallback(() => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const startTimer = useCallback((bust: () => void) => {
    stopTimer();
    if (refreshMs > 0) {
      timerRef.current = window.setInterval(bust, refreshMs);
    }
  }, [refreshMs, stopTimer]);

  const restartWithBackoff = useCallback((bust: () => void) => {
    stopTimer();
    const delay = backoffRef.current;
    backoffRef.current = Math.min(Math.ceil(backoffRef.current * 1.6), maxBackoff);
    window.clearTimeout(retryTimerRef.current);
    retryTimerRef.current = window.setTimeout(bust, delay);
  }, [maxBackoff, stopTimer]);

  const bust = useCallback(function bust() {
    const video = getVideo(videoFrameRef.current);
    if (!runningRef.current || !video) return;
    const handleFailure = () => {
      window.clearTimeout(firstPictureTimerRef.current);
      hasLiveFrameRef.current = false;
      setIsLive(false);
      restartWithBackoff(bust);
      findProblem(src).then((found) => {
        if (runningRef.current && !hasLiveFrameRef.current) setProblem(found);
      });
    };
    window.clearTimeout(firstPictureTimerRef.current);
    if (!hasLiveFrameRef.current) {
      // A connection that opens but brings no picture causes neither load nor error
      firstPictureTimerRef.current = window.setTimeout(() => {
        if (!runningRef.current) return;
        video.onload = video.onerror = null;
        video.remove();
        videoFrameRef.current?.contentWindow?.stop();
        handleFailure();
      }, FIRST_PICTURE_TIMEOUT_MS);
    }
    video.onload = () => {
      if (!runningRef.current) return;
      window.clearTimeout(firstPictureTimerRef.current);
      hasLiveFrameRef.current = true;
      setProblem(undefined);
      setAspectRatio(`${video.naturalWidth} / ${video.naturalHeight}`);
      setIsLive(true);
      backoffRef.current = initialBackoff; // reset on success
      startTimer(bust);
    };
    video.onerror = () => {
      if (runningRef.current) handleFailure();
    };
    const sep = src.includes("#") ? "&" : "#";
    video.src = `${src}${sep}t=${Date.now()}`;
  }, [src, initialBackoff, startTimer, restartWithBackoff]);

  // Some browsers swap the iframe's document for a new one once it has loaded
  const handleFrameLoad = useCallback(() => {
    if (!videoFrameRef.current?.contentDocument?.querySelector("img")) bust();
  }, [bust]);

  const handleClick = useCallback(() => {
    if (videoFrameRef?.current?.classList.contains('full')) {
      return;
    }
    if (videoSize == VIDEO_SIZE.LARGE) {
      setVideoSize(VIDEO_SIZE.MEDIUM);
    } else if (videoSize == VIDEO_SIZE.MEDIUM) {
      setVideoSize(VIDEO_SIZE.SMALL);
    } else {
      setVideoSize(VIDEO_SIZE.LARGE);
    }

    
    if (overlayRef?.current?.classList.contains('flash')) {
      overlayRef?.current.classList.remove('flash')
      setTimeout(()=> overlayRef?.current?.classList.add('flash'), 50);
    }
  }, [videoSize, overlayRef]);

   const handleToggleFullscreenClick = useCallback((event: React.MouseEvent<HTMLDivElement, MouseEvent>) => {
    videoEnclosureRef.current?.classList.toggle('video-maximized');
    videoFrameRef.current?.classList.toggle('full');
    lastFrameRef.current?.classList.toggle('full');
    alarmStatusIndicatorRef.current?.classList.toggle('displaynone');
  }, [videoFrameRef, videoEnclosureRef, alarmStatusIndicatorRef]);

  useLayoutEffect(() => {
    if (lastFrame) {
      lastFrameRef.current?.getContext("2d")?.drawImage(lastFrame.canvas, 0, 0);
    }
  }, [lastFrame]);

  // A layout effect, as its cleanup still finds the iframe in the page
  useLayoutEffect(() => {
    const frame = videoFrameRef.current;
    runningRef.current = true;
    bust(); // kick off

    const vis = () => {
      if (!document.hidden) bust();
    };
    const online = () => bust();

    document.addEventListener("visibilitychange", vis);
    window.addEventListener("online", online);

    return () => {
      runningRef.current = false;
      stopTimer();
      window.clearTimeout(retryTimerRef.current);
      window.clearTimeout(firstPictureTimerRef.current);
      const video = getVideo(frame);
      if (video && hasLiveFrameRef.current) {
        saveLastFrame(src, video);
      }
      hasLiveFrameRef.current = false;
      video?.remove();
      frame?.contentWindow?.stop();
      document.removeEventListener("visibilitychange", vis);
      window.removeEventListener("online", online);
    };
  }, [src, bust, stopTimer]);

  const showLastFrame = !isLive && !!lastFrame;
  const isEmpty = !isLive && !lastFrame;

  return (
    <div style={{width: "fit-content", height: "fit-content", position: "relative"}} ref={videoEnclosureRef} data-empty={isEmpty || undefined}>
      <div ref={fullscreenButtonRef} className="video-fullscreen-button" onClick={handleToggleFullscreenClick}>
        <img src={"/assets/fullscreen.svg"} height="50" width="50" alt="Toggle Fullscreen" />
      </div>
      <div ref={alarmStatusIndicatorRef} className="video-fullscreen-alarm-status-indicator displaynone">
        <PowerIndicator secondsPerRotation={isArmed ? 1 : 0} color={isArmed ? "cyan" : "maroon"} dotColor={isArmed ? "#215dbe" : "red"}></PowerIndicator>
      </div>
      <div
        ref={overlayRef}
        className="video-overlay flash">{videoSize[0].toUpperCase()}
      </div>
      <div onClick={handleClick}>
        <iframe
            className={`video roundedCorners ${videoSize}`}
            id={"securityVideo"}
            title="Security video"
            tabIndex={-1}
            style={isLive ? {aspectRatio} : {display: "none"}}
            onLoad={handleFrameLoad}
            ref={videoFrameRef}
        />
        {lastFrame && <canvas
            className={`video video-last-frame roundedCorners ${videoSize}`}
            width={lastFrame.canvas.width}
            height={lastFrame.canvas.height}
            style={showLastFrame ? {} : {display: "none"}}
            ref={lastFrameRef}
        />}
      </div>
      {isEmpty && <div className="video-waiting-label">{problem ? `No video. ${problem} Still trying…` : "Waiting for video…"}</div>}
      {showLastFrame && <div className="video-last-frame-label">
        {problem ? `${problem} Still trying.` : "Reconnecting."} Picture from {ParseUtils.formatDate(lastFrame.pausedAt)}
      </div>}
    </div>
  );
};

export default MjpegImage;