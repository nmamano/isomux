// The videos on /small-business and /hosted. A page shows a picture in a
// button; YouTube loads only when the visitor presses it. The links are here
// and nowhere else: a new upload changes one id.
//
//   <button type="button" class="yt" data-video="bakery" aria-label="...">
//
// A press puts a youtube-nocookie.com player in the button's place and starts
// it. A second video brings the first one's picture back: one voice at a time.
(function () {
  var VIDEOS = {
    bakery: "Rva2t2tvPtQ",
    hvac: "CcsjWQTPPL8",
    creator: "CE3W5eIAumM",
    founders: "5fHhU7CqfWk",
  };
  var playing = null;

  function stop() {
    if (playing) playing.iframe.replaceWith(playing.button);
    playing = null;
  }

  function play(button) {
    stop();
    var iframe = document.createElement("iframe");
    iframe.className = "yt";
    iframe.title = button.getAttribute("aria-label");
    iframe.allow = "autoplay; encrypted-media; fullscreen; picture-in-picture";
    iframe.allowFullscreen = true;
    // YouTube refuses to play in a page that sends no referrer.
    iframe.referrerPolicy = "strict-origin-when-cross-origin";
    iframe.src =
      "https://www.youtube-nocookie.com/embed/" +
      VIDEOS[button.dataset.video] +
      "?autoplay=1&playsinline=1&rel=0";
    button.replaceWith(iframe);
    iframe.focus();
    playing = { button: button, iframe: iframe };
  }

  document.querySelectorAll("button.yt").forEach(function (button) {
    button.addEventListener("click", function () {
      play(button);
    });
  });

  // The row of videos on /small-business. Without this script it is a plain row
  // that scrolls; the arrows after it move it by as many videos as it shows.
  var row = document.querySelector(".video-row");
  if (!row) return;
  var nav = row.nextElementSibling;
  var arrows = Array.from(nav.querySelectorAll("button"));
  var videos = Array.from(row.children);
  var calm = window.matchMedia("(prefers-reduced-motion: reduce)");
  // The video where a slide that is under way ends: a second press counts from
  // there.
  var goal = null;
  // The step of the last check. The scroll event can see a new width before the
  // observer below does.
  var step = 0;

  function sizes() {
    var box = row.getBoundingClientRect();
    var pad = parseFloat(window.getComputedStyle(row).paddingLeft) || 0;
    var first = videos[0].getBoundingClientRect().left;
    var step = videos[1].getBoundingClientRect().left - first;
    var shown = Math.max(1, Math.round((box.width - 2 * pad) / step));
    return {
      left: box.left + pad,
      right: box.right - pad,
      shown: shown,
      // In videos from the first one; a part while the row slides.
      at: (box.left + pad - first) / step,
      step: step,
      last: videos.length - shown,
    };
  }

  function check() {
    var now = sizes();
    if (!(now.step > 0)) return;
    // Where the film plays. Its place counts, not the player: that has the
    // size of the screen in full screen.
    var place = videos.find(function (video) {
      return playing && video.contains(playing.iframe);
    });
    var film = place && place.getBoundingClientRect();
    if (Math.abs(now.step - step) > 1) {
      step = now.step;
      goal = null;
      // A turned phone shows fewer videos: the one that plays stays in view.
      if (film && (film.left < now.left - 1 || film.right > now.right + 1)) {
        row.scrollTo({
          left: row.scrollLeft + film.left - now.left,
          behavior: "instant",
        });
        now = sizes();
        film = place.getBoundingClientRect();
      }
    }
    if (goal !== null && Math.abs(now.at - goal) < 0.02) goal = null;
    var at = goal === null ? Math.round(now.at) : goal;
    arrows.forEach(function (arrow) {
      var end = arrow.dataset.turn < 0 ? at <= 0 : at >= now.last;
      // Not "disabled": that drops the keyboard's place.
      arrow.setAttribute("aria-disabled", String(end));
    });
    // No sound from a film that the row moved out of view.
    if (film && (film.right <= now.left + 1 || film.left >= now.right - 1)) {
      stop();
    }
  }

  arrows.forEach(function (arrow) {
    arrow.addEventListener("click", function () {
      if (arrow.getAttribute("aria-disabled") === "true") return;
      var now = sizes();
      var from = goal === null ? Math.round(now.at) : goal;
      goal = Math.min(
        now.last,
        Math.max(0, from + arrow.dataset.turn * now.shown),
      );
      row.scrollTo({
        left: row.scrollLeft + (goal - now.at) * now.step,
        behavior: calm.matches ? "instant" : "smooth",
      });
      check();
    });
  });
  // The visitor moves the row by hand: no goal.
  function free() {
    goal = null;
  }
  ["wheel", "touchstart", "pointerdown", "keydown"].forEach(function (name) {
    row.addEventListener(name, free, { passive: true });
  });
  row.addEventListener("scroll", check, { passive: true });
  new window.ResizeObserver(check).observe(row);
  nav.hidden = false;
  check();
})();
