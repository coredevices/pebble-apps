# pebble-stopwatch
Simple pebble stopwatch built to be published by Pebble in the store.

![alt Stopwatch 1](assets/Reset.png)
![alt Stopwatch 2](assets/Two%20laps.png)
![alt Stopwatch 3](assets/Scrolling.png)

Press Select to start, pause or resume. While running, press Up to record a lap or Down to reset.
The watch keeps the latest 22 laps. When paused, use Up and Down to scroll if the list is long.
For a short list, Down resets while paused.

Hold Select for 700 ms to switch all recorded splits between relative and absolute times.
Relative (default) shows each lap’s duration. Absolute (ABS beside the clock) shows elapsed
stopwatch time at each lap, excluding pauses. The choice survives reset and reopening the app.

## Manual split checks

- On a fresh install, record laps at 10 and 25 seconds. Expect about 15 and 10 seconds, newest first.
  Hold Select while running. Expect ABS and 25 and 10 seconds, with the timer still running.
- Pause, wait, toggle twice and reopen. Check that ABS, the paused total and both splits remain.
  Resume and record at 30 seconds elapsed. Expect 30 seconds absolute and about 5 seconds relative.
- Record 24 laps roughly one second apart from reset. Pause and scroll. Expect absolute times
  from about 24 down to 3 seconds and relative times around one second throughout.
- Resume and reset with Down. Verify the list clears and the selected mode remains.

## Changelog

### v1.4.0
- Hold Select to switch between lap durations and elapsed times since the start.

### v1.3.1
- Added Emery and Gabbro platform support
- Fixed UI scaling for larger displays (dynamic height calculation)

Thanks to [Thomas Buchheit](https://github.com/thomas5014) for contributing Emery/Gabbro support and UI scaling fixes.
