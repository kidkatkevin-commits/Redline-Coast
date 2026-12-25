# Redline Coast

An arcade pseudo-3D racing game that runs in the browser. Open `index.html` or play it on GitHub Pages.

- 9 tracks, traffic levels, near-miss bonuses, nitro, garage with car bodies and spoilers
- Keyboard, touch and gamepad controls (Esc to quit a run)
- Lobbies: peer-to-peer over WebRTC (PeerJS). One player creates a lobby and shares the 4-digit code; the host must stay in it.

## Checks

Automated checks open the game in a headless browser, race on every track, and join a lobby with a simulated friend:

```
npm test
```

They need Node 20 or newer. Before the first run, do `npm install` and `npx playwright install chromium`. The game itself is still just `index.html`, with nothing to build or install.
