// Served to the page in place of the PeerJS library. It connects the page to one simulated friend, with no network.
// Tests steer the friend through window.friend:
//   gap   how far ahead of the player the friend drives, in track units (a road segment is 200)
//   x     position across the road, measured from where the player started
//   v     speed the friend reports, in units per second
//   more  anything else to send, on top of the above
// friend.lane is where the player started; friend.player is the last thing the player sent.
(function () {
  "use strict";
  var FRIEND_ID = "friend", UPDATE_MS = 50, wasRacing = false;
  var friend = window.friend = { gap: 1500, x: 0, v: 0, more: {}, lane: 0, player: {} };

  function presence() {
    var me = friend.player, racing = me.st === "racing" && typeof me.z === "number";
    if (racing && !wasRacing) friend.lane = me.x;
    wasRacing = racing;
    return Object.assign({
      n: "FRIEND", c: [0, 255, 0], bd: 0, sp: 0, s: 0, b: 0, cp: 0,
      st: racing ? "racing" : "ready", rk: me.rk, rl: me.rl, rly: me.rly, rs: me.rs, // same track and car mode as the player
      z: racing ? me.z + friend.gap : null, x: racing ? friend.lane + friend.x : null, v: racing ? friend.v : null
    }, friend.more);
  }

  function emitter(o) {
    var handlers = {};
    o.on = function (type, fn) { (handlers[type] = handlers[type] || []).push(fn); };
    o.emit = function (type, value) { (handlers[type] || []).slice().forEach(function (fn) { fn(value); }); };
    return o;
  }

  // receive(message) handles what the page sends; next() makes the friend's next message.
  function connection(peerId, receive, next) {
    var c = emitter({ peer: peerId, open: false }), timer;
    c.send = function (m) { receive(structuredClone(m)); };
    c.close = function () { clearInterval(timer); c.open = false; c.emit("close"); };
    setTimeout(function () {
      c.open = true; c.emit("open");
      timer = setInterval(function () { c.emit("data", structuredClone(next())); }, UPDATE_MS);
    }, 10);
    return c;
  }

  window.Peer = function (id) {
    var peer = emitter(this), conn = null;
    peer.id = id || "player";
    peer.destroy = function () { if (conn) conn.close(); };

    // The page joined a lobby: the friend is the host and sends out the whole roster.
    peer.connect = function (hostId) {
      return conn = connection(hostId,
        function (m) { if (m.t === "p") Object.assign(friend.player, m.d); },
        function () { return { t: "r", l: [{ id: hostId, p: presence() }, { id: peer.id, p: friend.player }] }; });
    };

    setTimeout(function () {
      peer.emit("open", peer.id);
      if (!id) return;
      // The page created the lobby: the friend joins it and sends only its own updates.
      conn = connection(FRIEND_ID,
        function (m) { if (m.t === "r") friend.player = m.l.filter(function (e) { return e.id === id; })[0].p; },
        function () { return { t: "p", d: presence() }; });
      peer.emit("connection", conn);
    }, 10);
  };
})();
