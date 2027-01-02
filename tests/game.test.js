"use strict";
// Runs index.html in headless Chromium. Time is simulated, so results do not depend on how fast the machine is.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const GAME = path.join(__dirname, "..", "index.html");
const FAKE_PEER = path.join(__dirname, "fake-peer.js");
const URL = "http://redline.test/";
const COUNTDOWN_MS = 4500;

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { if (browser) await browser.close(); });

async function openGame(t, cfg) {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  t.after(() => page.close());
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.stack || String(e)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (url === URL) return route.fulfill({ path: GAME });
    if (url.includes("peerjs")) return route.fulfill({ path: FAKE_PEER });
    return route.fulfill({ status: 204 }); // web fonts and anything else: stay offline
  });
  if (cfg) await page.addInitScript((c) => localStorage.setItem("redline-cfg", JSON.stringify(c)), cfg);
  await page.clock.install();
  await page.goto(URL);
  await page.clock.runFor(1000); // the lobby becomes available shortly after load
  return { page, errors };
}

const hudNumber = async (page, id) => Number(await page.textContent("#" + id));

/* ---------- page and races ---------- */
test("the page loads and shows the menu without script errors", async (t) => {
  const { page, errors } = await openGame(t);
  assert.ok(await page.isVisible("#go"), "the start button should be visible");
  assert.deepEqual(errors, []);
});

test("a race starts and drives on every track without script errors", async (t) => {
  const { page, errors } = await openGame(t);
  await page.click("#go"); // title screen to level select
  const trackButtons = page.locator("#opts .optrow").first().locator("button");
  const tracks = await trackButtons.allTextContents();
  assert.ok(tracks.length > 0, "the menu should list tracks");
  for (let i = 0; i < tracks.length; i++) {
    await trackButtons.nth(i).click();
    await page.click("#go");
    await page.clock.runFor(COUNTDOWN_MS);
    assert.ok(await page.isHidden("#overlay"), `${tracks[i]}: the menu should close for the race`);
    const timeAtStart = await hudNumber(page, "time");
    await page.keyboard.down("ArrowUp");
    await page.clock.runFor(2000);
    assert.ok(await hudNumber(page, "kmh") > 0, `${tracks[i]}: the car should move under throttle`);
    assert.ok(await hudNumber(page, "time") < timeAtStart, `${tracks[i]}: the race clock should run down`);
    await page.keyboard.up("ArrowUp");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await page.click("#go");
    assert.ok(await page.isVisible("#opts"), `${tracks[i]}: pressing Esc twice should return to the menu`);
    assert.deepEqual(errors, [], tracks[i]);
  }
});

test("nitro drains at a rate that makes a full tank last about four and a half seconds", async (t) => {
  const { page, errors } = await openGame(t, { tk: 0, tf: 0, sd: 0 });
  const tank = () => page.evaluate(() => new DOMMatrix(document.getElementById("nbar").style.transform).a);
  await page.click("#go");
  await page.click("#go");
  await page.clock.runFor(COUNTDOWN_MS);
  await page.keyboard.down("ArrowUp");
  await page.clock.runFor(1500); // slow enough to stay on the road without steering
  const before = await tank();
  await page.keyboard.down("Space");
  await page.clock.runFor(1000);
  const used = before - await tank();
  assert.ok(used > 0.2 && used < 0.24, `one second of nitro used ${used} of the tank`);
  assert.deepEqual(errors, []);
});

/* ---------- two-player lobby ---------- */
// The player stays parked, so the player's car only ever changes lane when the friend bumps it.
async function joinFriend(t, role) {
  const { page, errors } = await openGame(t, { tk: 0, tf: 0, sd: 0 }); // first track, no traffic
  await page.click("#lobbybtn");
  await page.click("#rok"); // the lobby rules come first
  if (role === "host") {
    await page.click("#lnew");
  } else {
    await page.fill("#pcode", "1234");
    await page.click("#ljoin");
  }
  await page.clock.runFor(500);
  assert.match(await page.textContent("#lb"), /FRIEND/, "the friend should be listed in the lobby");
  return { page, errors };
}

async function raceWithFriend(t, role, mode, friend) {
  const { page, errors } = await joinFriend(t, role);
  await page.click("#lpick");
  await page.click(`#opts button:text-is("${mode}")`);
  await page.evaluate((f) => Object.assign(window.friend, f), friend);
  await page.click("#go");
  await page.clock.runFor(COUNTDOWN_MS + 2000);
  assert.deepEqual(errors, []);
  const { player, lane } = await page.evaluate(() => window.friend);
  assert.equal(player.st, "racing", "the player should be racing");
  return { page, errors, player, lane };
}

// The friend's car is bright green, a color nothing else on the first track uses.
function friendPixels(page) {
  return page.evaluate(() => {
    const cv = document.getElementById("c");
    const d = cv.getContext("2d").getImageData(0, 0, cv.width, cv.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] < 90 && d[i + 1] > 150 && d[i + 2] < 90) n++;
    return n;
  });
}

// Both roles matter: the game builds its list of players differently for the host and for a guest.
for (const role of ["host", "guest"]) {
  test(`lobby as ${role}, ghost mode: a friend ahead is visible`, async (t) => {
    const { page } = await raceWithFriend(t, role, "GHOST", { gap: 1500, x: 0.5, v: 600 });
    assert.ok(await friendPixels(page) > 20, "the friend's car should be drawn on the road");
    await page.evaluate(() => { window.friend.gap = -3000; });
    await page.clock.runFor(500);
    assert.equal(await friendPixels(page), 0, "a friend behind the player should not be drawn");
  });

  test(`lobby as ${role}, ghost mode: a friend in the same spot does not collide`, async (t) => {
    const { player, lane } = await raceWithFriend(t, role, "GHOST", { gap: 0, x: 0.1, v: 600 });
    assert.equal(player.x, lane, "the player's car should not be pushed");
  });

  test(`lobby as ${role}, solid mode: a friend in the same spot collides`, async (t) => {
    const { player, lane } = await raceWithFriend(t, role, "SOLID", { gap: 0, x: 0.1, v: 600 });
    assert.ok(player.x < lane, `the player's car should be pushed left, away from the friend (x is ${player.x})`);
  });

  for (const [where, friend] of [
    ["far ahead", { gap: 1500, x: 0.1, v: 600 }],
    ["far behind", { gap: -1500, x: 0.1, v: 600 }],
    ["alongside in another lane", { gap: 0, x: 0.8, v: 600 }]
  ]) {
    test(`lobby as ${role}, solid mode: a friend ${where} does not collide`, async (t) => {
      const { player, lane } = await raceWithFriend(t, role, "SOLID", friend);
      assert.equal(player.x, lane, "the player's car should not be pushed");
    });
  }
}

const rows = (page, sel) => page.locator(sel).allTextContents();

for (const role of ["host", "guest"]) {
  test(`lobby as ${role}: when a friend presses Start, the player starts too`, async (t) => {
    const { page, errors } = await joinFriend(t, role);
    await page.evaluate(() => {
      const more = window.friend.more = { st: "ready", go: 12345, ga: Date.now() + 3000, tk: 2, tf: 0, sd: 0, df: 1, wx: 1, ly: 1, ls: 7, ts: Date.now(), j: 1 };
      setTimeout(() => { delete more.st; }, 3000);
    });
    await page.clock.runFor(2800);
    let me = await page.evaluate(() => window.friend.player);
    assert.deepEqual([me.st, me.go, me.rk], ["ready", 12345, 2], "same race and track, still counting down");
    await page.clock.runFor(500);
    me = await page.evaluate(() => window.friend.player);
    assert.equal(me.st, "racing", "the light should be green");
    assert.deepEqual(errors, []);
  });

  test(`lobby as ${role}: the score list puts the highest score first and shows laps`, async (t) => {
    const { page } = await raceWithFriend(t, role, "GHOST", { gap: 1500, x: 0.5, v: 0, more: { s: 900, lp: 1.2 } });
    let list = await rows(page, "#board .brow");
    assert.match(list[0], /FRIEND.*L2.*900/);
    await page.evaluate(() => { window.friend.more = { s: 0, lp: 0 }; });
    await page.keyboard.down("ArrowUp");
    await page.clock.runFor(3000);
    list = await rows(page, "#board .brow");
    assert.doesNotMatch(list[0], /FRIEND/);
    assert.match(list[1], /FRIEND/);
  });

  test(`lobby as ${role}: results wait for the last racer, then show laps and scores`, async (t) => {
    const { page, errors } = await raceWithFriend(t, role, "GHOST", { gap: 1500, x: 0.5, v: 0 });
    // The player stays parked, so their clock runs out after 40 seconds.
    await page.evaluate(() => { const go = window.friend.player.go; window.friend.more = { go, st: "racing", s: 4321, lp: 2.3, rk: 0, z: 9000, x: 0, v: 0 }; setInterval(() => { window.friend.more.at = Date.now(); }, 100); });
    await page.clock.runFor(42000);
    assert.ok(await page.isVisible("#watch"), "the player should be watching the friend");
    await page.click("#wres");
    assert.match(await page.textContent("#resnote"), /WAITING/);
    assert.ok(await page.isDisabled("#go"), "the next race waits for the friend");
    await page.evaluate(() => { window.friend.more.st = "done"; });
    await page.clock.runFor(1000);
    assert.equal(await page.textContent("#resnote"), "FRIEND WINS!");
    assert.match((await rows(page, "#res .lrow"))[0], /1\. FRIEND.*2\.3 LAPS.*4321/);
    await page.clock.runFor(5000);
    assert.ok(await page.isEnabled("#go"));
    assert.deepEqual(errors, []);
  });
}

for (const role of ["host", "guest"]) {
  test(`lobby as ${role}: a player who is out watches the friend until they finish`, async (t) => {
    const { page, errors } = await raceWithFriend(t, role, "GHOST", { gap: 1500, x: 0.5, v: 0 });
    await page.evaluate(() => {
      const go = window.friend.player.go;
      window.friend.more = { go, st: "racing", s: 4321, tl: 17, cp: 3, lp: 2.3, rk: 0, z: 9000, x: 0, v: 6000, tr: [9800, 0, 0, 1, 0] };
      setInterval(() => { window.friend.more.at = Date.now(); }, 100);
    });
    await page.clock.runFor(42000);
    assert.match(await page.textContent("#wname"), /WATCHING FRIEND/);
    assert.deepEqual([await hudNumber(page, "time"), await hudNumber(page, "score"), await hudNumber(page, "cp")], [17, 4321, 3], "the friend's numbers");
    const me = await page.evaluate(() => window.friend.player);
    assert.ok(me.wt, "the friend should be told they are being watched");
    assert.equal(me.s, 0, "watching must not change the player's own score");
    await page.evaluate(() => { window.friend.more.st = "done"; });
    await page.clock.runFor(1000);
    assert.ok(await page.isHidden("#watch"));
    assert.equal(await page.textContent("#resnote"), "FRIEND WINS!");
    assert.deepEqual(errors, []);
  });
}

for (const role of ["host", "guest"]) {
  test(`lobby as ${role}: a level picked during someone's results does not change them`, async (t) => {
    const { page, errors } = await raceWithFriend(t, role, "GHOST", { gap: 1500, x: 0.5, v: 0 });
    await page.keyboard.down("ArrowUp");
    await page.clock.runFor(20000);
    await page.keyboard.up("ArrowUp");
    await page.evaluate(() => { window.friend.more = { st: "done", go: window.friend.player.go, s: 1, lp: 0.1 }; });
    await page.clock.runFor(60000);
    const laps = async () => (await rows(page, "#res .lrow")).find((r) => r.includes("(YOU)")).match(/[\d.]+ LAPS?/)[0];
    const before = await laps();
    await page.evaluate(() => Object.assign(window.friend.more, { tk: 8, tf: 0, sd: 0, ts: Date.now() + 1e6, j: 1 }));
    await page.clock.runFor(1000);
    assert.equal(await page.evaluate(() => window.friend.player.tk), 0, "the player has not picked a level themselves");
    assert.equal(await laps(), before);
    assert.deepEqual(errors, []);
  });
}

test("letting go of nitro on the results screen does not start a new race", async (t) => {
  const { page } = await openGame(t, { tk: 0, tf: 0, sd: 0 });
  await page.click("#go");
  await page.click("#go");
  await page.clock.runFor(COUNTDOWN_MS);
  await page.keyboard.down("Space");
  await page.clock.runFor(42000);
  await page.keyboard.down("Space"); // the key repeats while it is held
  await page.keyboard.up("Space");
  assert.ok(await page.isVisible("#res"));
  await page.keyboard.press("Space");
  assert.ok(await page.isHidden("#overlay"), "a new press should start the next race");
});

test("solo results show laps and total score", async (t) => {
  const { page, errors } = await openGame(t, { tk: 0, tf: 0, sd: 0 });
  await page.click("#go");
  await page.click("#go");
  await page.clock.runFor(COUNTDOWN_MS + 42000);
  const list = await rows(page, "#res .lrow");
  assert.equal(list.length, 1);
  assert.match(list[0], /0\.0 LAPS0$/);
  assert.ok(await page.isEnabled("#go"));
  assert.deepEqual(errors, []);
});

for (const role of ["host", "guest"]) {
  test(`lobby as ${role}: a friend can start a race on the last track in the list`, async (t) => {
    const { page, errors } = await joinFriend(t, role);
    const last = await page.evaluate(async () => {
      const html = await (await fetch(location.href)).text(), more = window.friend.more;
      const tk = html.match(/^      name: "/gm).length - 1;
      Object.assign(more, { st: "ready", go: 12345, ga: Date.now() + 3000, tk, tf: 0, sd: 0, df: 1, wx: 1, ly: 0, ls: 7, ts: Date.now(), j: 1 });
      return tk;
    });
    await page.clock.runFor(1000);
    const me = await page.evaluate(() => window.friend.player);
    assert.deepEqual([me.st, me.rk, me.rl], ["ready", last, 7], "same track and same road as the friend");
    assert.deepEqual(errors, []);
  });
}

test("Speedway laps are short, and each one adds time", async (t) => {
  const { page, errors } = await joinFriend(t, "host"); // in a lobby the page reports its lane, so the test can steer
  await page.click("#lpick");
  await page.click('#opts button:has-text("SPEEDWAY")');
  await page.click('#opts button:text-is("SET TRACK")');
  await page.click("#go");
  await page.clock.runFor(COUNTDOWN_MS);
  await page.keyboard.down("ArrowUp");
  let before = await hudNumber(page, "time"), gained = false, steps = 0;
  while (steps++ < 80 && !gained) {
    const { x } = await page.evaluate(() => window.friend.player);
    await page.keyboard[x > 0 ? "down" : "up"]("ArrowLeft");
    await page.clock.runFor(200);
    const now = await hudNumber(page, "time");
    gained = now > before; before = now;
  }
  assert.ok(gained, "a lap from a standing start should take under 16 seconds");
  await page.clock.runFor(500); // the finish line stands just before the point where the lap count goes up
  assert.equal(await page.textContent("#lap"), "LAP 2");
  assert.equal(await hudNumber(page, "cp"), 1, "one finish line per lap");
  assert.deepEqual(errors, []);
});

/* ---------- rules, reports and blocks ---------- */
test("the lobby rules are shown until they are accepted", async (t) => {
  const { page } = await openGame(t);
  await page.click("#lobbybtn");
  await page.click("#rback");
  await page.click("#lobbybtn");
  assert.equal(await page.locator("#lnew").count(), 0, "no lobby before the rules are accepted");
  await page.click("#rok");
  await page.click("#lback");
  await page.click("#lobbybtn");
  assert.ok(await page.isVisible("#lnew"), "accepted rules should not come back");
});

for (const role of ["host", "guest"]) {
  test(`lobby as ${role}: a friend can be reported and blocked`, async (t) => {
    const { page, errors } = await joinFriend(t, role);
    await page.click("#lplay");
    assert.match(await page.getAttribute("#plist a", "href"), /Player%20report%3A%20FRIEND/);
    await page.click('#plist button:text-is("Block")');
    await page.clock.runFor(500);
    assert.doesNotMatch(await page.textContent("#card"), /FRIEND/);
    // The friend hosts the guest's lobby, so blocking them there means leaving it.
    assert.equal(await page.locator("#lnew").count(), role === "guest" ? 1 : 0);
    assert.deepEqual(errors, []);
  });
}

test("offensive driver names are refused", async (t) => {
  const { page } = await openGame(t);
  await page.click("#garbtn");
  const nameAfter = async (typed) => { await page.fill("#gname", typed); await page.locator("#gname").blur(); return page.inputValue("#gname"); };
  assert.equal(await nameAfter("KEV 86"), "KEV 86");
  for (const bad of ["Sh1t Driver", "FVCK", "555 123 4567"]) assert.equal(await nameAfter(bad), "KEV 86", bad);
  assert.match(await page.textContent("#card"), /PICK ANOTHER NAME/);
  for (const fine of ["MATSUSHITA", "THERAPIST", "SCUNTHORPE"]) assert.equal(await nameAfter(fine), fine);
});

/* ---------- player levels ---------- */
const savedXp = (page) => page.evaluate(() => Number(localStorage.getItem("redline-xp")));

// Drives until the clock runs out and returns the final score.
// Sideways movement per unit of road does not depend on speed, so it shows how sharp the steering itself is.
test("nitro makes the steering about 30% sharper", async (t) => {
  const { page, errors } = await joinFriend(t, "host");
  await page.click("#go");
  await page.clock.runFor(COUNTDOWN_MS);
  const player = () => page.evaluate(() => ({ x: window.friend.player.x, z: window.friend.player.z }));
  const sharpness = async (key) => {
    await page.keyboard.down(key);
    await page.clock.runFor(150);
    const a = await player();
    await page.clock.runFor(500);
    const b = await player();
    await page.keyboard.up(key);
    return Math.abs(b.x - a.x) / (b.z - a.z);
  };
  await page.keyboard.down("ArrowUp");
  await page.clock.runFor(1000);
  const normal = await sharpness("ArrowRight");
  await page.keyboard.down("Space");
  await page.clock.runFor(500);
  const nitro = await sharpness("ArrowLeft");
  assert.ok(nitro / normal > 1.2 && nitro / normal < 1.4, `steering on nitro was ${nitro / normal} times as sharp`);
  assert.deepEqual(errors, []);
});

async function finishRace(page) {
  await page.keyboard.down("ArrowUp");
  for (let i = 0; i < 40 && !(await page.isVisible("#res")); i++) await page.clock.runFor(5000);
  await page.keyboard.up("ArrowUp");
  return hudNumber(page, "score");
}

test("a solo race adds its score to XP once, and the level survives a reload", async (t) => {
  const { page, errors } = await openGame(t, { tk: 0, tf: 0, sd: 0, df: 2, ly: 1 });
  assert.match(await page.textContent("#xp"), /LEVEL 1.*0 \/ 50,000 XP/);
  await page.evaluate(() => localStorage.setItem("redline-xp", "49999"));
  await page.click("#go");
  await page.click("#go");
  await page.clock.runFor(COUNTDOWN_MS);
  const score = await finishRace(page);
  assert.ok(score > 0);
  assert.equal(await savedXp(page), 49999 + score);
  assert.match(await page.textContent("#xp"), /LEVEL UP!.*LEVEL 2.*\/ 75,000 XP/);
  await page.click("#menubtn");
  assert.equal(await savedXp(page), 49999 + score, "leaving the results must not add the score again");
  await page.reload();
  assert.match(await page.textContent("#xp"), /LEVEL 2/);
  assert.deepEqual(errors, []);
});

test("the score is multiplied by 1.0 on Easy, 1.2 on Normal and 1.4 on Hard", async (t) => {
  // The same short straight drive with no traffic, so only the multiplier differs.
  const scores = await Promise.all([0, 1, 2].map(async (df) => {
    const { page, errors } = await openGame(t, { tk: 0, tf: 0, sd: 0, df, ly: 1 });
    await page.click("#go");
    assert.match(await page.textContent("#opts"), new RegExp(`Score x${["1\\.0", "1\\.2", "1\\.4"][df]}`));
    await page.click("#go");
    await page.clock.runFor(COUNTDOWN_MS);
    await page.keyboard.down("ArrowUp");
    await page.clock.runFor(4000);
    const score = await hudNumber(page, "score");
    assert.deepEqual(errors, []);
    return score;
  }));
  assert.ok(scores[0] > 200, `the Easy score was ${scores[0]}`);
  assert.ok(Math.abs(scores[1] / scores[0] - 1.2) < 0.03, `scores were ${scores}`);
  assert.ok(Math.abs(scores[2] / scores[0] - 1.4) < 0.03, `scores were ${scores}`);
});

test("a race that is quit still adds its score", async (t) => {
  const { page } = await openGame(t, { tk: 0, tf: 0, sd: 0 });
  await page.click("#go");
  await page.click("#go");
  await page.clock.runFor(COUNTDOWN_MS);
  await page.keyboard.down("ArrowUp");
  await page.clock.runFor(4000);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  const xp = await savedXp(page);
  assert.ok(xp > 0);
  assert.equal(xp, await hudNumber(page, "score"));
});

for (const role of ["host", "guest"]) {
  test(`lobby as ${role}: racing with one friend gives 1.1 times the XP`, async (t) => {
    const { page, errors } = await joinFriend(t, role);
    await page.click("#go");
    await page.clock.runFor(COUNTDOWN_MS);
    const score = await finishRace(page);
    assert.equal(await savedXp(page), Math.round(score * 11 / 10));
    assert.match(await page.textContent("#xp"), /1\.1x LOBBY BONUS/);
    assert.deepEqual(errors, []);
  });
}

/* ---------- Android back button ---------- */
test("back goes up one screen and leaves the app only from the title", async (t) => {
  const { page } = await openGame(t);
  const back = () => page.evaluate(() => window.redlineBack());
  assert.equal(await back(), false);
  await page.click("#go");
  assert.equal(await back(), true);
  assert.equal(await back(), false, "back from the level menu should reach the title");
  await page.click("#go");
  await page.click("#go");
  assert.equal(await back(), true, "the first back in a race pauses it");
  assert.ok(await page.isVisible("#presume"));
  assert.equal(await back(), true);
  assert.ok(await page.isVisible("#go"), "the second back quits to the title");
});

/* ---------- pause, saved settings and phones ---------- */
async function startSolo(page) {
  await page.click("#go");
  await page.click("#go");
  await page.clock.runFor(COUNTDOWN_MS);
}

test("a solo race pauses, resumes after a short count, and stops when the page is hidden", async (t) => {
  const { page, errors } = await openGame(t, { tk: 0, tf: 0 });
  await startSolo(page);
  await page.keyboard.press("p");
  assert.ok(await page.isVisible("#presume"));
  const before = await page.textContent("#time");
  await page.clock.runFor(5000);
  assert.equal(await page.textContent("#time"), before, "the clock should stand still while paused");
  await page.click("#presume");
  await page.clock.runFor(2000);
  assert.equal(await page.textContent("#time"), before, "the clock should wait for the count");
  await page.clock.runFor(4000);
  assert.ok(Number(await page.textContent("#time")) < Number(before), "the clock should run again");
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  assert.ok(await page.isVisible("#presume"), "leaving the page should pause");
  assert.deepEqual(errors, []);
});

test("quitting a race keeps a new best score", async (t) => {
  const { page } = await openGame(t, { tk: 0, tf: 0, df: 1, ly: 1 });
  await startSolo(page);
  await page.keyboard.down("ArrowUp");
  await page.clock.runFor(8000);
  const score = await hudNumber(page, "score");
  await page.keyboard.press("p");
  await page.click("#pquit");
  assert.ok(score > 0);
  assert.ok(Number(await page.evaluate(() => localStorage.getItem("redline-best2-0-0"))) >= score);
});

test("mute is remembered", async (t) => {
  const { page } = await openGame(t);
  await page.click("#snd");
  await page.reload();
  await page.clock.runFor(100);
  assert.match(await page.getAttribute("#snd", "class"), /off/);
});

test("the menu appears while the font and lobby downloads hang", async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.route("**/*", (route) => { if (route.request().url() === URL) return route.fulfill({ path: GAME }); });
  await page.goto(URL, { waitUntil: "commit" });
  await page.waitForSelector("#go", { timeout: 5000 });
});

test("an upright phone gets an unstretched picture, and a thumb can slide between the steering buttons", async (t) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  t.after(() => context.close());
  const page = await context.newPage();
  await page.route("**/*", (route) => route.request().url() === URL ? route.fulfill({ path: GAME }) : route.fulfill({ status: 204 }));
  await page.goto(URL);
  const [w, h] = await page.evaluate(() => { const c = document.getElementById("c"); return [c.width, c.height]; });
  assert.ok(Math.abs(w / h - 390 / 844) < 0.01, `canvas is ${w}x${h}`);
  await page.tap("#go");
  await page.tap("#go");
  const l = await page.locator("#tl").boundingBox(), r = await page.locator("#tr").boundingBox();
  const cdp = await context.newCDPSession(page);
  const touch = (type, x) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y: l.y + 20 }] });
  const on = () => page.evaluate(() => ["tl", "tr"].filter((id) => document.getElementById(id).classList.contains("on")).join());
  await touch("touchStart", l.x + 20);
  assert.equal(await on(), "tl");
  await touch("touchMove", r.x + 20);
  assert.equal(await on(), "tr");
  await touch("touchEnd");
  assert.equal(await on(), "");
});

// Opens the game with window.inGame(code), which lets a test reach the game's own variables.
async function openInside(t, options) {
  const page = await browser.newPage(options);
  t.after(() => page.close());
  const html = fs.readFileSync(GAME, "utf8"), end = html.lastIndexOf("})();");
  await page.route("**/*", (route) => route.request().url() === URL
    ? route.fulfill({ contentType: "text/html", body: html.slice(0, end) + "window.inGame = function (code) { return eval(code); };" + html.slice(end) })
    : route.fulfill({ status: 204 }));
  await page.goto(URL);
  return page;
}

test("every speed bump and pothole in The Hood can be felt", async (t) => {
  const page = await openInside(t);
  const [felt, total] = await page.evaluate(() => window.inGame(`(function () {
    cfg.tk = TRACKS.findIndex(function (t) { return t.scenery === "hood"; }); cfg.tf = 0; beginRace(null); state = "race";
    var felt = 0, all = segments.filter(function (s) { return s.bumps; });
    all.forEach(function (s) {
      position = (s.index - 3) * segL - playerZ; speed = maxSpeed; hop = 0;
      for (var i = 0, most = 0; i < 10; i++) { playerX = s.bumps[0].x; update(1 / 60); most = Math.max(most, hop); }
      if (most > 0) felt++;
    });
    return [felt, all.length];
  })()`));
  assert.ok(total > 0);
  assert.equal(felt, total);
});

/* ---------- turn GPS ---------- */
test("the GPS points the right way and counts down correctly on every track", async (t) => {
  const page = await openInside(t);
  const report = await page.evaluate(() => window.inGame(`TRACKS.flatMap(function (track, tk) {
    return [0, 1].map(function (ly) {
      cfg.tk = tk; cfg.ly = ly; cfg.tf = 0; beginRace(null); state = "race";
      var bad = [], seen = 0, was = null, due = 0, clockT = 0, dt = 1 / 60, promised = 0;
      speed = maxSpeed; position = 0;
      for (var d = 0; d < trackLength * 1.2; d += speed * dt) {
        updateHud();
        var text = $("gtime").textContent, dir = $("garrow").classList.contains("left") ? -1 : 1, then = $("gthen").classList.contains("left") ? -1 : 1;
        if (text === "NOW") {
          var curve = findSeg(position + playerZ).curve;
          if (curve * dir <= 0) bad.push("wrong way at " + d);
          if (was !== "NOW") { seen++; if (due && Math.abs(clockT - due) > 0.1) bad.push("off by " + (clockT - due)); if (promised && promised !== dir) bad.push("THEN was wrong"); }
          due = 0; promised = then;
        } else if (!due) due = clockT + parseFloat(text);
        was = text; clockT += dt; position = wrapPos(position + speed * dt, trackLength);
      }
      return { name: track.name + " " + LAYOUTS[ly], seen: seen, turns: turns.length, bad: bad };
    });
  })`));
  assert.equal(report.length, 30);
  for (const r of report) {
    assert.deepEqual(r.bad, [], r.name);
    assert.ok(r.seen >= r.turns, `${r.name}: ${r.seen} of ${r.turns} turns announced`);
  }
});

for (const [name, viewport] of [["upright", { width: 360, height: 740 }], ["sideways", { width: 740, height: 360 }]]) {
  test(`the GPS shows only while racing and covers nothing on ${name} phones`, async (t) => {
    const page = await openInside(t, { viewport, hasTouch: true, isMobile: true });
    await page.waitForSelector("#go");
    assert.ok(await page.isHidden("#gps"), "the menu should not show it");
    await page.evaluate(() => window.inGame('beginRace(null); state = "race"; updateHud();'));
    const gps = await page.locator("#gps").boundingBox();
    for (const id of ["snd", "quit", "time", "score", "cp"]) {
      const b = await page.locator("#" + id).boundingBox();
      assert.ok(gps.x + gps.width <= b.x || b.x + b.width <= gps.x || gps.y + gps.height <= b.y, `it overlaps #${id}`);
    }
  });
}

/* ---------- lap progress ---------- */
for (const role of ["host", "guest"]) {
  test(`lobby as ${role}: the lap progress shows both racers, and friends who are out disappear from it`, async (t) => {
    const { page, errors } = await raceWithFriend(t, role, "GHOST", { gap: 20000, x: 0.5, v: 0 });
    const lead = () => page.evaluate(() => {
      const [me, other] = [".at.me", ".at:not(.me)"].map((s) => parseFloat(document.querySelector("#pline " + s).style.left));
      return other - me;
    });
    assert.match(await page.textContent("#pme"), /^YOU \d+%$/);
    assert.deepEqual(await rows(page, "#prog .tag"), ["F"]);
    const near = await lead();
    assert.ok(near > 0, "the friend is ahead");
    await page.evaluate(() => { window.friend.gap = 40000; });
    await page.clock.runFor(500);
    const far = await lead();
    assert.ok(Math.abs(far - 2 * near) < 0.1, `twice as far ahead should be twice as far along: ${near} then ${far}`);
    const lap = await page.evaluate(() => window.friend.player.lp);
    await page.evaluate((lp) => { window.friend.more = { lp }; }, lap + far / 100 + 1);
    await page.clock.runFor(500);
    assert.deepEqual(await rows(page, "#prog .tag"), ["F+1"], "a lap ahead");
    await page.evaluate(() => { window.friend.more = { st: "done" }; });
    await page.clock.runFor(500);
    assert.deepEqual(await rows(page, "#prog .tag"), []);
    assert.deepEqual(errors, []);
  });
}

test("a solo race has no lap progress bar", async (t) => {
  const { page } = await openGame(t);
  await startSolo(page);
  assert.ok(await page.isVisible("#gps"), "the race should be on");
  assert.ok(await page.isHidden("#prog"));
});

for (const [name, viewport] of [["upright", { width: 360, height: 740 }], ["sideways", { width: 740, height: 360 }], ["small sideways", { width: 640, height: 320 }]]) {
  test(`the lap progress covers nothing on ${name} phones, and side by side friends can both be read`, async (t) => {
    const page = await openInside(t, { viewport, hasTouch: true, isMobile: true });
    await page.waitForSelector("#go");
    await page.evaluate(() => window.inGame(`
      const pal = (peer, at) => ({ peer, isMe: false, updatedAt: Date.now(), presence: { n: peer, c: [0, 255, 0], st: "racing", rk: runTrack, rl: runSeed, rly: runLy, z: at * trackLength, x: 0, v: 0, lp: 1 + at } });
      lobby = { peers: () => [{ peer: "me", isMe: true, presence: {} }, pal("ANN", 0.99), pal("BOB", 0.99), pal("CAT", 0.01)], presence: () => Promise.resolve(), now: () => Date.now() };
      beginRace(null); state = "race"; trackFriends(0); updateProgress(1);`));
    const box = (sel) => page.locator(sel).boundingBox();
    const apart = (a, b) => a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
    const bar = await box("#prog");
    for (const id of ["snd", "quit", "gps", "time", "score", "lap", "cp"]) assert.ok(apart(bar, await box("#" + id)), `it overlaps #${id}`);
    const tags = await page.locator("#prog .tag").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON()));
    assert.equal(tags.length, 3);
    tags.forEach((a, i) => {
      assert.ok(a.left >= bar.x - 0.5 && a.right <= bar.x + bar.width + 0.5, "a tag sticks out");
      tags.slice(i + 1).forEach((b) => assert.ok(apart(a, b), "two tags overlap"));
    });
  });
}

test("holding the gas into the trees crashes once per tree, instead of over and over", async (t) => {
  const page = await openInside(t);
  // The set track, so that the trees are always in the same places.
  const crashes = await page.evaluate(() => window.inGame(`(function () {
    cfg.tk = 0; cfg.ly = 1; cfg.tf = 0; beginRace(null); state = "race";
    var count = 0, realCrash = crash;
    crash = function (power, soft) { count++; realCrash(power, soft); };
    keys = { ArrowUp: true, ArrowRight: true };
    for (var i = 0; i < 12 * 60; i++) { timeLeft = 40; update(1 / 60); }
    return count;
  })()`));
  assert.ok(crashes >= 1, "the car should have hit a tree");
  assert.ok(crashes <= 8, `${crashes} crashes in 12 seconds`); // it was over 300 when each frame against a tree counted
});

test("a tree crash at top speed empties the music, and it builds again", async (t) => {
  const page = await openInside(t);
  const r = await page.evaluate(() => window.inGame(`(function () {
    cfg.tk = 0; cfg.ly = 1; cfg.tf = 0; beginRace(null); state = "race";
    initAudio();
    var clockT = 0, dt = 1 / 60, crashes = 0, realCrash = crash;
    crash = function (power, soft) { crashes++; realCrash(power, soft); };
    Object.defineProperty(ac, "currentTime", { get: function () { return clockT; } });
    function run(seconds, each) { for (var s = 0; s < seconds; s += dt) { if (each) each(); update(dt); clockT += dt; updateHeat(); } }
    keys.up = keys.ArrowUp = true;
    var full = 0, low = 1, again = 0;
    run(15, function () { speed = maxSpeed; playerX = 0; timeLeft = 40; });
    full = heat;
    var tree = segments.findIndex(function (s, i) { return i > 50 && s.props.some(function (p) { return p.solid && Math.abs(p.o) > 1.2; }); });
    playerX = segments[tree].props.filter(function (p) { return p.solid && Math.abs(p.o) > 1.2; })[0].o;
    position = wrapPos((tree - 1) * segL - playerZ, trackLength); speed = maxSpeed;
    run(1, function () { low = Math.min(low, heat); });
    var hits = crashes;
    run(1.5, function () { playerX = 0; low = Math.min(low, heat); });
    run(12, function () { speed = maxSpeed; playerX = 0; timeLeft = 40; });
    again = heat;
    return { full: full, hits: hits, low: low, again: again, chug: CHUG_AT };
  })()`));
  assert.equal(r.full, 1, "top speed should reach full guitar");
  assert.equal(r.hits, 1, "the tree should count once");
  assert.ok(r.low < r.chug, `the guitars should drop out (lowest level ${r.low})`);
  assert.equal(r.again, 1, "the guitars should come back");
});

test("the music is quiet at a standstill, brings in distorted guitars at speed, and calms down after stopping", async (t) => {
  const page = await openInside(t), errors = [];
  page.on("pageerror", (e) => errors.push(e.stack || String(e)));
  await page.clock.install();
  await page.reload();
  await page.clock.runFor(1000);
  // Run the audio clock on simulated time, and count the notes that are played into a distorted amp (a WaveShaper).
  await page.evaluate(() => {
    const outs = new Map(), connect = AudioNode.prototype.connect, start = AudioBufferSourceNode.prototype.start;
    const distorted = (n) => n instanceof WaveShaperNode || (outs.get(n) || []).some(distorted);
    window.guitarNotes = 0;
    AudioNode.prototype.connect = function (to) {
      if (this instanceof AudioBufferSourceNode || this instanceof GainNode || this instanceof BiquadFilterNode) {
        // the echo feeds back into itself, so stop following at delays
        if (to instanceof AudioNode && !(to instanceof DelayNode)) outs.set(this, (outs.get(this) || []).concat(to));
      }
      return connect.apply(this, arguments);
    };
    AudioBufferSourceNode.prototype.start = function () { if (distorted(this)) window.guitarNotes++; return start.apply(this, arguments); };
    const t0 = performance.now();
    Object.defineProperty(BaseAudioContext.prototype, "currentTime", { get: () => (performance.now() - t0) / 1000 });
    Object.defineProperty(BaseAudioContext.prototype, "state", { get: () => "running" });
  });
  const notesDuring = async (ms) => {
    const before = await page.evaluate(() => window.guitarNotes);
    await page.clock.runFor(ms);
    return await page.evaluate(() => window.guitarNotes) - before;
  };
  await page.evaluate(() => window.inGame("cfg.tk = 0; cfg.ly = 1; cfg.tf = 0; cfg.sd = 0; initAudio(); beginRace(null)"));
  await page.evaluate(() => window.inGame("setInterval(function () { playerX = 0; }, 10)")); // stay in the middle of the road
  assert.equal(await notesDuring(COUNTDOWN_MS + 2000), 0, "no distorted guitar while the car stands still");
  await page.keyboard.down("ArrowUp");
  let top = 0, loud = 0;
  for (let i = 0; i < 40 && !loud; i++) { loud = await notesDuring(500); top = Math.max(top, await hudNumber(page, "kmh")); }
  assert.ok(loud > 0, `the guitars should come in with speed (reached ${top} km/h)`);
  await page.keyboard.up("ArrowUp");
  await page.keyboard.down("ArrowDown");
  await page.clock.runFor(4000);
  assert.equal(await notesDuring(2000), 0, "the guitars should leave once the car has stopped");
  assert.deepEqual(errors, []);
});

/* ---------- controller ---------- */
// A pretend Xbox controller. Everything below is played with it alone.
const BTN = { A: 0, B: 1, X: 2, LB: 4, RB: 5, LT: 6, RT: 7, START: 9, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15 };
async function openWithPad(t, cfg, id = "Xbox 360 Controller (STANDARD GAMEPAD)") {
  const { page, errors } = await openGame(t, cfg);
  await page.evaluate((padName) => {
    window.rumbles = [];
    window.fakePad = {
      id: padName, index: 0, connected: true, mapping: "standard", axes: [0, 0, 0, 0],
      buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })),
      vibrationActuator: { playEffect: (type, o) => { window.rumbles.push(o); return Promise.resolve("complete"); } },
    };
    navigator.getGamepads = () => [null, window.fakePad];
    window.fakePad.index = 1;
  }, id);
  const hold = (n, on = true) => page.evaluate(([b, v]) => { window.fakePad.buttons[b] = { pressed: v, value: v ? 1 : 0 }; }, [n, on]);
  const press = async (...list) => {
    for (const n of list) { await hold(n); await page.clock.runFor(50); await hold(n, false); await page.clock.runFor(50); }
  };
  const stick = (x, y) => page.evaluate((a) => { window.fakePad.axes = [a[0], a[1], 0, 0]; }, [x, y]);
  const focused = () => page.evaluate(() => document.activeElement.id || document.activeElement.textContent);
  // Moves with the D-pad until the control is chosen, trying each direction in turn like a player would.
  const reach = async (want, dirs) => {
    for (const d of dirs) { if (await focused() === want) return; await press(BTN[d]); }
    assert.equal(await focused(), want);
  };
  await press(BTN.A); // wakes the controller
  return { page, errors, hold, press, stick, focused, reach };
}

test("controller: the first press only wakes it, then a race can be started, driven, paused and quit", async (t) => {
  const { page, errors, hold, press, stick } = await openWithPad(t, { tk: 0, tf: 0, sd: 0 });
  assert.ok(await page.isVisible("#garbtn"), "the waking press should leave the title screen alone");
  await press(BTN.A);
  assert.ok(await page.isVisible("#opts"));
  await press(BTN.START);
  assert.match(await page.textContent("#padhint"), /RT GAS/);
  await page.clock.runFor(COUNTDOWN_MS);
  await hold(BTN.RT);
  await page.clock.runFor(2000);
  const fast = await hudNumber(page, "kmh");
  assert.ok(fast > 50, `RT should drive, got ${fast}`);
  await stick(0.5, 0.8); // steering with a sloppy thumb must not brake
  await page.clock.runFor(300);
  assert.ok(await hudNumber(page, "kmh") >= fast);
  await stick(0, 0);
  const tank = () => page.evaluate(() => new DOMMatrix(document.getElementById("nbar").style.transform).a);
  const full = await tank();
  await hold(BTN.X); await page.clock.runFor(300); await hold(BTN.X, false);
  assert.ok(await tank() >= full, "X should be free");
  await hold(BTN.A); await page.clock.runFor(300); await hold(BTN.A, false);
  assert.ok(await tank() < full, "A should use nitro");
  const before = await hudNumber(page, "kmh");
  await hold(BTN.LT); // with the gas still held
  await page.clock.runFor(1000);
  assert.ok(await hudNumber(page, "kmh") < before - 30, "LT should brake even with RT held");
  await hold(BTN.LT, false); await hold(BTN.RT, false);
  await press(BTN.START);
  assert.ok(await page.isVisible("#presume"));
  await press(BTN.DOWN, BTN.DOWN);
  await press(BTN.A);
  assert.equal(await page.textContent("#prumble"), "Rumble: off");
  await press(BTN.UP, BTN.A);
  assert.ok(await page.isVisible("#garbtn"), "Quit race should return to the title");
  assert.deepEqual(errors, []);
});

test("controller: every control on every menu can be reached", async (t) => {
  const { page, errors, press } = await openWithPad(t, { tk: 0, tf: 0, sd: 0 });
  // Walks the whole menu outward from where the focus starts, and lists what it could not get to.
  const missed = () => page.evaluate(async ([U, D, L, R]) => {
    const all = () => [...document.querySelectorAll("#card button, #card input, #snd, #lbbtn")].filter((e) => !e.disabled);
    const seen = new Set([document.activeElement]), queue = [document.activeElement];
    while (queue.length) {
      const from = queue.shift();
      for (const b of from.type === "range" ? [U, D] : [U, D, L, R]) {
        from.focus({ preventScroll: true });
        window.fakePad.buttons[b] = { pressed: true, value: 1 }; await window.step();
        window.fakePad.buttons[b] = { pressed: false, value: 0 }; await window.step();
        const at = document.activeElement;
        if (!seen.has(at)) { seen.add(at); queue.push(at); }
      }
    }
    return all().filter((e) => !seen.has(e)).map((e) => e.id || e.textContent || e.getAttribute("aria-label"));
  }, [BTN.UP, BTN.DOWN, BTN.LEFT, BTN.RIGHT]);
  await page.exposeFunction("step", () => page.clock.runFor(34));
  const open = { title: null, levels: "#go", garage: "#garbtn", board: "#lbbtn", rules: "#lobbybtn" };
  for (const [name, sel] of Object.entries(open)) {
    if (sel) await page.evaluate((s) => document.querySelector(s).click(), sel);
    await page.clock.runFor(50);
    assert.deepEqual(await missed(), [], name);
    await press(BTN.B);
    assert.ok(await page.isVisible("#garbtn"), `${name}: B should go back to the title`);
  }
  assert.deepEqual(errors, []);
});

test("controller: settings, sliders, a driver name and a lobby code work without a keyboard", async (t) => {
  const { page, errors, press, focused, reach } = await openWithPad(t, { tk: 0, tf: 0, sd: 0 });
  await press(BTN.A, BTN.RB);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("redline-cfg")).tk), 1, "RB should pick the next level");
  await press(BTN.B);
  await reach("garbtn", ["DOWN", "DOWN"]);
  await press(BTN.A);
  await page.focus("#g-r");
  const red = Number(await page.inputValue("#g-r"));
  await press(red > 100 ? BTN.LEFT : BTN.RIGHT);
  assert.equal(Number(await page.inputValue("#g-r")), red + (red > 100 ? -5 : 5));
  await page.focus("#gname");
  await press(BTN.A);
  for (let i = 0; i < 12; i++) await press(BTN.X);
  await press(BTN.DOWN, BTN.A, BTN.RIGHT, BTN.A, BTN.START); // below 1 is A, then B
  assert.equal(await page.inputValue("#gname"), "AB");
  await press(BTN.B);
  assert.equal(await page.evaluate(() => localStorage.getItem("redline-name")), "AB");
  await reach("lobbybtn", ["DOWN"]);
  await press(BTN.A, BTN.A); // the rules, then "I agree"
  await page.focus("#pcode");
  await press(BTN.A, BTN.A, BTN.RIGHT, BTN.A, BTN.RIGHT, BTN.A, BTN.RIGHT, BTN.A, BTN.A); // 1 2 3 4, Done
  assert.equal(await page.inputValue("#pcode"), "1234");
  assert.equal(await focused(), "ljoin");
  await press(BTN.A);
  await page.clock.runFor(500);
  assert.match(await page.textContent("#lb"), /FRIEND/);
  assert.deepEqual(errors, []);
});

test("controller: crashes rumble, nitro held at the finish does not restart, and unplugging pauses", async (t) => {
  const { page, errors, hold, press } = await openWithPad(t, { tk: 0, tf: 0, sd: 0 }, "Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 0ce6)");
  await press(BTN.A, BTN.START);
  assert.match(await page.textContent("#padhint"), /R2 GAS/);
  await page.clock.runFor(COUNTDOWN_MS);
  await page.evaluate(() => { const e = new Event("gamepaddisconnected"); e.gamepad = window.fakePad; window.fakePad.connected = false; window.dispatchEvent(e); });
  assert.ok(await page.isVisible("#presume"), "losing the controller should pause");
  await page.evaluate(() => { window.fakePad.connected = true; });
  await press(BTN.A, BTN.A);
  await page.clock.runFor(3500);
  await hold(BTN.RT); await hold(BTN.LEFT);
  await page.clock.runFor(6000);
  assert.ok(await page.evaluate(() => window.rumbles.length) > 0, "leaving the road should rumble");
  for (let i = 0; i < 300 && !(await page.isVisible("#res")); i++) await page.clock.runFor(500);
  await press(BTN.A);
  assert.ok(await page.isVisible("#res"), "a press right after the finish should be ignored");
  await page.clock.runFor(1000);
  await press(BTN.A);
  assert.ok(await page.isHidden("#overlay"), "Race again should work after that");
  assert.deepEqual(errors, []);
});
