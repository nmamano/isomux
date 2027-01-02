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

  // The row of videos on /small-business goes round: it has a copy of all the
  // videos on each side, and when it stops on a copy it moves by one whole
  // round, which nobody sees. Two arrows move it by as many videos as it
  // shows. Without this it is a plain row that scrolls.
  //
  // A film plays only in an original: a press on a copy first moves the row by
  // a round, so that the original stands where the copy stood.
  var row = document.querySelector(".video-row");
  if (!row) return;
  var nav = row.nextElementSibling;
  var videos = Array.from(row.children);
  var count = videos.length;
  var calm = window.matchMedia("(prefers-reduced-motion: reduce)");

  // Screen readers and the keyboard meet each video once. Not "inert": a copy
  // can be pressed.
  function copies() {
    return videos.map(function (video) {
      var copy = video.cloneNode(true);
      copy.removeAttribute("id");
      copy.setAttribute("aria-hidden", "true");
      copy.querySelector("button").tabIndex = -1;
      return copy;
    });
  }
  row.prepend.apply(row, copies());
  row.append.apply(row, copies());

  // Places are counted in videos from the first original; copies are at
  // -count..-1 and count..2 * count - 1.
  //
  // Where the row last stood still.
  var at = 0;
  // Where a slide that is under way ends: a second press counts from there.
  var goal = null;
  // The step of the last check. The scroll event can see a new width before the
  // observer below does.
  var step = 0;
  // A finger or a mouse button is down on the row: it does not go back by a
  // round, or the release lands on another video than the press.
  var finger = false;
  var button = false;
  var still = 0;

  function sizes() {
    var box = row.getBoundingClientRect();
    var pad = parseFloat(window.getComputedStyle(row).paddingLeft) || 0;
    var first = videos[0].getBoundingClientRect().left;
    var step = videos[1].getBoundingClientRect().left - first;
    return {
      left: box.left + pad,
      right: box.right - pad,
      shown: Math.max(1, Math.round((box.width - 2 * pad) / step)),
      // A part while the row slides.
      at: (box.left + pad - first) / step,
      step: step,
    };
  }

  function go(place, behavior) {
    var now = sizes();
    row.scrollTo({
      left: row.scrollLeft + (place - now.at) * now.step,
      behavior: behavior,
    });
  }

  /** At once to this place, or to the nearest one that shows the film. */
  function stand(place, film) {
    if (film >= 0) {
      var shown = sizes().shown;
      place = Math.min(film, Math.max(film - shown + 1, place));
    }
    at = place;
    goal = null;
    go(place, "instant");
  }

  function check() {
    var now = sizes();
    if (!(now.step > 0)) return;
    // Where the film plays. Its place counts, not the player: that has the
    // size of the screen in full screen.
    var film = videos.findIndex(function (video) {
      return playing && video.contains(playing.iframe);
    });
    if (Math.abs(now.step - step) > 1) {
      step = now.step;
      // A turned phone shows fewer videos: the one that plays stays in view.
      stand(goal === null ? at : goal, film);
      now = sizes();
    }
    if (film >= 0) {
      // No sound from a film that the row moved out of view.
      var place = videos[film].getBoundingClientRect();
      if (place.right <= now.left + 1 || place.left >= now.right - 1) stop();
    }
    clearTimeout(still);
    still = setTimeout(settle, 150);
  }

  function settle() {
    var now = sizes();
    if (finger || button || !(now.step > 0)) return;
    // A busy computer: the slide still goes on.
    if (goal !== null && Math.abs(now.at - goal) > 0.02) return;
    goal = null;
    var place = Math.round(now.at);
    at = place;
    // A film is in view, and an original: a round would take it away.
    if (!playing) at = ((place % count) + count) % count;
    if (at !== place) go(at, "instant");
  }

  nav.querySelectorAll("button").forEach(function (arrow) {
    arrow.addEventListener("click", function () {
      var now = sizes();
      var by = arrow.dataset.turn * now.shown;
      var from = goal === null ? Math.round(now.at) : goal;
      // Many fast presses: back by a round before the copies end.
      if (from + by < -count || from + by > 2 * count - now.shown) {
        var round = Math.sign(by) * count;
        from -= round;
        go(Math.round(now.at) - round, "instant");
      }
      goal = from + by;
      go(goal, calm.matches ? "instant" : "smooth");
    });
  });

  // Before the button's own listener: the original of the pressed video stands
  // in view, also when the row slides.
  row.addEventListener(
    "click",
    function (e) {
      var picture = e.target.closest("button.yt");
      if (!picture) return;
      var place = Array.from(row.children).indexOf(picture.parentElement);
      var film = place % count;
      var round = place - count - film;
      stand(Math.round(sizes().at) - round, film);
      if (round) videos[film].querySelector("button.yt").click();
    },
    true,
  );

  // The visitor moves the row by hand: no goal.
  function free() {
    goal = null;
  }
  ["wheel", "touchstart", "pointerdown", "keydown"].forEach(function (name) {
    row.addEventListener(name, free, { passive: true });
  });
  ["touchstart", "touchend", "touchcancel"].forEach(function (name) {
    row.addEventListener(
      name,
      function (e) {
        finger = e.touches.length > 0;
        check();
      },
      { passive: true },
    );
  });
  // A finger that moves the row sends "pointercancel" and is still down.
  row.addEventListener("pointerdown", function (e) {
    button = e.pointerType !== "touch";
  });
  // The release can be outside the row.
  ["pointerup", "pointercancel"].forEach(function (name) {
    window.addEventListener(name, function (e) {
      if (!button || e.pointerType === "touch") return;
      button = false;
      check();
    });
  });
  row.addEventListener("scroll", check, { passive: true });
  new window.ResizeObserver(check).observe(row);
  nav.hidden = false;
  check();
})();
