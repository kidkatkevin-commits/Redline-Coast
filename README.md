# Redline Coast

An arcade pseudo-3D racing game that runs in the browser. Open `index.html` or play it on GitHub Pages.

- Level select with 15 tracks, 3 difficulties (score x1.0, x1.2 and x1.4), weather (random, sunny, cloudy, rain), 5 traffic levels, and a random or set road
- Turn GPS: which way the next bend goes, the seconds until it, and the way the one after goes
- Near-miss bonuses, nitro, garage with car bodies and spoilers
- Player levels: each race's score is added to your XP, with a bonus for every other player in your lobby. Saved on the device.
- Keyboard, touch and gamepad controls (Esc or P pauses a solo race). Every menu works with a controller too, with button hints, on-screen keys for names and lobby codes, and rumble
- Lobbies: peer-to-peer over WebRTC (PeerJS). One player creates a lobby and shares the 4-digit code; the host must stay in it.
- Everyone in a lobby starts together. If your time runs out first, you watch the friends still racing. The race ends when the last player runs out of time, then the results show laps and scores
- Lap progress, lobby races only: a bar with the lap's checkpoints, how far around you are, and a tag for every friend still racing. `+1` or `-1` on a tag means they are a lap ahead or behind
- The countdown voice was made with [CMU Flite](http://cmuflite.org) (voice `cmu_us_rms`, Carnegie Mellon University)
- The Android app in [`android/`](android/README.md) runs the same `index.html`.

## Checks

Automated checks open the game in a headless browser, race on every track, and join a lobby with a simulated friend:

```
npm test
```

They need Node 20 or newer. Before the first run, do `npm install` and `npx playwright install chromium`. The game itself is still just `index.html`, with nothing to build or install.
