# World leaderboard storage

Scores that players choose to share are kept in Cloud Firestore, on Firebase's no-cost Spark plan. The game talks to it directly, so there is no server to run.

## Setup

1. In the [Firebase console](https://console.firebase.google.com/), create a project without Google Analytics. Stay on the Spark plan.
2. **Authentication > Sign-in method:** enable **Anonymous**.
3. **Firestore:** create a Standard edition database in production mode.
4. **Firestore > Rules:** replace everything with [`firestore.rules`](firestore.rules) and publish.
5. **Project settings > Your apps:** register a web app. Put its `projectId` and `apiKey` into `CLOUD` in `index.html`. Both are public by design; the rules are what protects the data.

While `CLOUD` is empty, the world boards are hidden and the game never contacts Firebase.

## Data

`boards/{board}/scores/{player}` holds `n` (driver name), `s` (score) and `t` (time of the update). A board is `mode-level-traffic-difficulty-layout`, with mode `s` for single player and `m` for multiplayer; `m-0-2-1-1` is multiplayer on level 0, normal traffic, Normal difficulty, set track. The level number is the position in `TRACKS`, so add new levels at the end.

The rules let a player change only their own score, and only upward, up to 2,000,000. They cannot tell a real score from an invented one, because the race runs on the player's device. To remove a score, delete its document in the console.

`CLOUD_TOP` and `CLOUD_MAX` in `index.html` must match the limits in the rules.
