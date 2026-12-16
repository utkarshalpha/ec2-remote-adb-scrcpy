// Kept out of login.html so the page works under a script-src 'self' policy.
if (new URLSearchParams(location.search).has("failed")) {
  document.getElementById("failed").hidden = false;
}

// Phones: the first tap goes full screen and sideways, and so does any tap
// while the phone is upright. The browser allows full screen only inside a
// tap, and for a finger that is the pointerup. Android Chrome locks the screen
// sideways only in full screen; iPhone Safari does neither, so there the
// "Turn your phone sideways" screen is the answer.
(function () {
  var coarse = window.matchMedia("(pointer: coarse)");
  var upright = window.matchMedia("(orientation: portrait) and (max-width: 600px)");
  if (!coarse.matches || !document.fullscreenEnabled) return;
  document.getElementById("rotate-hint").hidden = false;
  var firstTap = true;
  document.addEventListener("pointerup", function () {
    var wanted = !document.fullscreenElement && (firstTap || upright.matches);
    firstTap = false;
    if (!wanted) return;
    document.documentElement.requestFullscreen({ navigationUI: "hide" }).then(function () {
      if (screen.orientation && screen.orientation.lock) {
        return screen.orientation.lock("landscape").catch(function () {});
      }
    }).catch(function () {});
  }, true);
})();
