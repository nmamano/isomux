// The landing page's live offices, clips, quotes and ghosts, for each language of the
// page (site/index.html and its copies). The Hosted page uses only the offices.

// The live offices. A .live-office box shows a picture first. Then the demo
// loads under it and draws the same scene, held still; the picture goes and
// the scene starts to move (ui/demo-hero.tsx). If the demo fails, the picture
// stays. The box names its scenes:
// - data-office: the demo's address;
// - data-office-phone: its address up to data-phone-max pixels. Without one,
//   the picture stays there.
(function () {
  const hero = document.querySelector(".hero-pic");
  const below = document.querySelector(".whole-office");
  const offices = [];

  function send(office, word) {
    office.frame.contentWindow.postMessage(
      "isomux-hero-" + word,
      location.origin,
    );
  }

  // Only the office with the most of it on screen moves.
  function move() {
    let top = null;
    for (const o of offices)
      if (o.live && o.seen > (top ? top.seen : 0)) top = o;
    for (const o of offices) {
      if (o === top || !o.moves) continue;
      o.moves = false;
      send(o, "stop");
    }
    if (!top || top.moves) return;
    top.moves = true;
    send(top, "go");
  }

  const inView = new IntersectionObserver(
    function (entries) {
      for (const e of entries)
        for (const o of offices)
          if (o.box === e.target) o.seen = e.intersectionRect.height;
      move();
    },
    { threshold: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1] },
  );

  window.addEventListener("message", function (e) {
    if (e.data !== "isomux-hero-ready") return;
    for (const o of offices) {
      if (!o.frame || e.source !== o.frame.contentWindow) continue;
      o.ready = true;
      swap(o);
    }
  });

  function load(o) {
    if (o.frame) o.frame.remove();
    o.frame = null;
    o.ready = o.live = o.moves = false;
    o.box.classList.remove("drawn", "live");
    const scene = o.phone.matches
      ? o.box.dataset.officePhone
      : o.box.dataset.office;
    if (!scene) return;
    o.frame = document.createElement("iframe");
    o.frame.title = "Isomux demo office";
    o.frame.tabIndex = -1;
    o.frame.setAttribute("aria-hidden", "true");
    o.frame.src = scene;
    o.box.appendChild(o.frame);
  }

  function swap(o) {
    // The hero's blurred copy goes to the sharp picture first.
    if (!o.ready || (o.box === hero && !hero.classList.contains("sharp")))
      return;
    o.ready = false;
    const shown = o.frame;
    o.box.classList.add("drawn");
    // Time for the browser to paint the scene under the picture.
    setTimeout(function () {
      requestAnimationFrame(function () {
        if (shown !== o.frame) return;
        o.box.classList.add("live");
        o.live = true;
        move();
        if (o.box === hero) watchBelow();
      });
    }, 600);
  }

  function start(box) {
    const o = {
      box: box,
      phone: matchMedia("(max-width: " + box.dataset.phoneMax + "px)"),
      seen: 0,
    };
    offices.push(o);
    inView.observe(box);
    load(o);
    // A turned phone or a resized window crosses to the other picture.
    o.phone.addEventListener("change", function () {
      load(o);
    });
    return o;
  }

  // The second office loads after the hero's, near the screen and while the
  // page stands still: the load holds the page for a moment.
  let watched = false;
  function watchBelow() {
    if (watched) return;
    watched = true;
    let isNear = false;
    let timer = 0;
    function wait() {
      clearTimeout(timer);
      if (isNear) timer = setTimeout(startBelow, 300);
    }
    function startBelow() {
      near.disconnect();
      window.removeEventListener("scroll", wait);
      start(below);
    }
    const near = new IntersectionObserver(
      function (entries) {
        isNear = entries[entries.length - 1].isIntersecting;
        wait();
      },
      { rootMargin: "600px" },
    );
    near.observe(below);
    window.addEventListener("scroll", wait, { passive: true });
  }

  // The first screen comes first: the page, then the hero's office.
  function startHero() {
    const o = start(hero);
    hero.querySelector("img").addEventListener("load", function () {
      swap(o);
    });
  }
  // The Hosted page has no hero picture: its one office is the first.
  function first() {
    if (hero) startHero();
    else if (below) start(below);
  }
  if (document.readyState === "complete") first();
  else window.addEventListener("load", first);
})();

// The clips: the file for the page's theme, loaded and played only in
// view. Reduced motion shows the poster. The page holds each address in full,
// because site-host/version-assets.ts puts its version in it.
(function () {
  const clips = document.querySelectorAll("[data-clip]");
  const light = matchMedia("(prefers-color-scheme: light)");
  const seen = new Set();
  function show(v) {
    const mode =
      document.documentElement.getAttribute("data-theme-mode") ||
      (light.matches ? "light" : "dark");
    const poster = v.getAttribute("data-" + mode + "-poster");
    if (v.poster.endsWith(poster)) return;
    v.poster = poster;
    v.src = v.getAttribute("data-" + mode);
  }
  function theme() {
    seen.forEach(function (v) {
      const playing = !v.paused;
      show(v);
      if (playing) v.play().catch(function () {});
    });
  }
  new MutationObserver(theme).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme-mode"],
  });
  light.addEventListener("change", theme);
  function load(v) {
    near.unobserve(v);
    seen.add(v);
    show(v);
  }
  const near = new IntersectionObserver(
    function (entries) {
      entries.forEach(function (e) {
        if (e.isIntersecting) load(e.target);
      });
    },
    { rootMargin: "600px" },
  );
  clips.forEach(function (v) {
    near.observe(v);
  });
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const inView = new IntersectionObserver(
    function (entries) {
      entries.forEach(function (e) {
        if (!e.isIntersecting) return e.target.pause();
        // After a jump this can run before the load, and a file that comes
        // after play() stops it.
        load(e.target);
        e.target.play().catch(function () {});
      });
    },
    { threshold: 0.4 },
  );
  clips.forEach(function (v) {
    inView.observe(v);
  });
})();

// A "Get started" button brings the ways to start to the middle of the screen,
// and they light up when they are there. Without this it is a plain jump.
(function () {
  const ways = document.querySelector(".ways");
  if (!ways) return;
  ways.tabIndex = -1;
  ways.addEventListener("animationend", function () {
    ways.classList.remove("lit");
  });
  const there = new IntersectionObserver(
    function (entries) {
      if (!entries[entries.length - 1].isIntersecting) return;
      there.disconnect();
      ways.classList.add("lit");
    },
    { threshold: 0.95 },
  );
  for (const button of document.querySelectorAll('a[href="#get-started"]'))
    button.addEventListener("click", function (e) {
      // A new tab or window.
      if (e.ctrlKey || e.metaKey || e.shiftKey) return;
      e.preventDefault();
      const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
      ways.scrollIntoView({
        block: "center",
        behavior: calm ? "auto" : "smooth",
      });
      // The keyboard goes on from the cards.
      ways.focus({ preventScroll: true });
      ways.classList.remove("lit");
      there.disconnect();
      there.observe(ways);
    });
})();

// The hero's link and the heading over the whole office: a word changes while it
// is in view. Screen readers keep the first word, and so does a visitor who wants
// less motion. The words before the last one of a phrase are in the text's colour.
// data-every: ms between two changes. data-steady: the place keeps the width of
// the first word, so the line stays as the page has it, and only the element
// after the turn (the link's arrow) moves to the end of the word.
function startTurn(turn) {
  const phrases = [turn.textContent.trim()].concat(
    turn.dataset.words.split("|"),
  );
  let at = 0;
  let timer = 0;
  let roll = null;
  let shown = null;
  const after = "steady" in turn.dataset ? turn.nextElementSibling : null;
  function make(phrase) {
    const cut = phrase.lastIndexOf(" ") + 1;
    const item = document.createElement("span");
    const word = document.createElement("b");
    word.textContent = phrase.slice(cut);
    item.append(phrase.slice(0, cut), word);
    roll.appendChild(item);
    return item;
  }
  // In em: a new text size keeps the fit.
  function fit() {
    const size = parseFloat(getComputedStyle(roll).fontSize);
    const own = shown.offsetWidth;
    let width = own;
    if (after) {
      const first = make(phrases[0]);
      width = first.offsetWidth;
      first.remove();
      after.style.transform = "translateX(" + (own - width) / size + "em)";
    }
    roll.style.width = width / size + "em";
  }
  // The word gets another width when its font arrives.
  const sized = new ResizeObserver(fit);
  function build() {
    const read = document.createElement("span");
    read.className = "read";
    read.textContent = phrases[0];
    roll = document.createElement("span");
    roll.className = "roll";
    roll.setAttribute("aria-hidden", "true");
    turn.replaceChildren(read, roll);
    shown = make(phrases[0]);
    fit();
    sized.observe(shown);
  }
  function change() {
    at = (at + 1) % phrases.length;
    const old = shown;
    shown = make(phrases[at]);
    shown.className = "next";
    fit();
    sized.disconnect();
    sized.observe(shown);
    // The browser has to see the start before the end.
    void shown.offsetWidth;
    shown.className = "";
    old.className = "gone";
    setTimeout(function () {
      old.remove();
    }, 700);
  }
  // A visitor who comes back to the page sees the same word for a full wait.
  let inView = false;
  function wait() {
    clearInterval(timer);
    if (inView && !document.hidden)
      timer = setInterval(change, Number(turn.dataset.every) || 2500);
  }
  document.addEventListener("visibilitychange", wait);
  window.addEventListener("focus", wait);
  new IntersectionObserver(
    function (entries) {
      inView = entries[entries.length - 1].isIntersecting;
      if (inView && !roll) build();
      wait();
    },
    { threshold: 1 },
  ).observe(turn.parentElement);
}
if (!matchMedia("(prefers-reduced-motion: reduce)").matches)
  document.querySelectorAll(".turn").forEach(startTurn);

// The row of quotes goes round: it has a copy of all the quotes on each side,
// and when it stops on a copy it moves by one whole round, which nobody sees.
// It also moves on by itself, until the visitor moves it. Without this it is a
// plain row that scrolls.
(function () {
  const row = document.querySelector(".quotes");
  if (!row) return;
  const box = row.parentElement;
  const calm = matchMedia("(prefers-reduced-motion: reduce)");
  const quotes = [...row.children];
  const count = quotes.length;

  // Screen readers, the keyboard and the page search meet each quote once.
  function copies() {
    return quotes.map(function (quote) {
      const copy = quote.cloneNode(true);
      copy.inert = true;
      copy.setAttribute("aria-hidden", "true");
      for (const el of copy.querySelectorAll("[id]")) el.removeAttribute("id");
      return copy;
    });
  }
  const before = copies();
  const after = copies();
  row.prepend(...before);
  row.append(...after);
  // A copy's ghost floats in step with its original.
  for (const side of [before, after])
    side.forEach(function (copy, i) {
      const now = quotes[i].querySelector("svg").getCurrentTime();
      copy.querySelector("svg").setCurrentTime(now);
    });
  row.tabIndex = 0;

  // Places are counted in quotes from the first original; copies are at
  // -count..-1 and count..2 * count - 1.
  let at = 0;
  // Where a move that is under way ends.
  let goal = null;
  function sizes() {
    const start = quotes[0].getBoundingClientRect().left;
    const edge = parseFloat(getComputedStyle(row).paddingLeft) || 0;
    return {
      first: start - row.getBoundingClientRect().left - edge + row.scrollLeft,
      step: (after[0].getBoundingClientRect().left - start) / count,
      shown: row.clientWidth - 2 * edge,
    };
  }
  function go(place, behavior) {
    const { first, step } = sizes();
    row.scrollTo({ left: first + place * step, behavior });
  }
  function move(by) {
    let from = goal ?? at;
    // Many fast clicks: back by a round before the copies end.
    const { step, shown } = sizes();
    const last = 2 * count - Math.round(shown / step);
    if (from + by < -count || from + by > last) {
      from -= Math.sign(by) * count;
      go(from, "instant");
    }
    goal = from + by;
    go(goal, calm.matches ? "instant" : "smooth");
  }

  let held = false;
  let still = 0;
  function settle() {
    if (held) return;
    const { first, step } = sizes();
    if (!step) return;
    const exact = (row.scrollLeft - first) / step;
    // A busy computer: the slide still goes on.
    if (goal !== null && Math.abs(exact - goal) > 0.02) return;
    goal = null;
    const place = Math.round(exact);
    at = ((place % count) + count) % count;
    if (at !== place) go(at, "instant");
  }
  function wait() {
    clearTimeout(still);
    still = setTimeout(settle, 150);
  }

  let timer = 0;
  let over = false;
  let focused = false;
  let inView = false;
  let done = false;
  function plan() {
    clearTimeout(timer);
    if (done || over || focused || !inView || document.hidden || calm.matches)
      return;
    timer = setTimeout(function () {
      move(1);
      plan();
    }, 8000);
  }
  // The visitor moves the row: it does not move by itself any more.
  function stop() {
    done = true;
    goal = null;
    plan();
  }

  for (const turn of row.nextElementSibling.querySelectorAll("button"))
    turn.addEventListener("click", function () {
      done = true;
      plan();
      const { step, shown } = sizes();
      move(turn.dataset.turn * Math.max(1, Math.round(shown / step) || 1));
    });
  let from = 0;
  row.addEventListener(
    "touchstart",
    function () {
      held = true;
      from = row.scrollLeft;
    },
    { passive: true },
  );
  for (const end of ["touchend", "touchcancel"])
    row.addEventListener(end, function (e) {
      held = e.touches.length > 0;
      wait();
    });
  row.addEventListener(
    "scroll",
    function () {
      if (held && Math.abs(row.scrollLeft - from) > 8) stop();
      wait();
    },
    { passive: true },
  );
  row.addEventListener(
    "wheel",
    function (e) {
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey) stop();
    },
    { passive: true },
  );
  row.addEventListener("keydown", function (e) {
    if (/^(Arrow(Left|Right)|Home|End)$/.test(e.key)) stop();
  });

  box.addEventListener("pointerenter", function (e) {
    over = e.pointerType !== "touch";
    plan();
  });
  box.addEventListener("pointerleave", function () {
    over = false;
    plan();
  });
  box.addEventListener("focusin", function () {
    focused = true;
    plan();
  });
  box.addEventListener("focusout", function () {
    focused = false;
    plan();
  });
  document.addEventListener("visibilitychange", plan);
  calm.addEventListener("change", plan);
  new IntersectionObserver(
    function (entries) {
      inView = entries[entries.length - 1].isIntersecting;
      plan();
    },
    { threshold: 0.5 },
  ).observe(row);
  // The first place, and the same quote again after a new width.
  go(at, "instant");
  new ResizeObserver(function () {
    goal = null;
    go(at, "instant");
  }).observe(row);
})();

// The ghosts of the quotes stand still for a visitor who wants less motion.
// They move by SVG animation: a CSS one gives each ghost, and most of the page
// under it, a layer of its own.
if (matchMedia("(prefers-reduced-motion: reduce)").matches)
  for (const ghost of document.querySelectorAll(".ghost")) {
    ghost.setCurrentTime(0);
    ghost.pauseAnimations();
  }
