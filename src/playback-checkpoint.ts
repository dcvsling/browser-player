// Time updates are frequent. Saving the player's entire library is synchronous.
export function createPlaybackCheckpoint(
  save: () => void,
  { delayMs = 5_000, schedule = setTimeout, cancel = clearTimeout } = {},
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  function flush() {
    if (timer === undefined) return;
    cancel(timer);
    timer = undefined;
    save();
  }
  return {
    mark() {
      if (timer === undefined) timer = schedule(flush, delayMs);
    },
    flush,
  };
}

export function isPlaybackBusy(video: Pick<HTMLMediaElement, "paused" | "ended" | "seeking">): boolean {
  return video.seeking || (!video.paused && !video.ended);
}
