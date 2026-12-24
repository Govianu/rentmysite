/* "How it works for space owners" video, and one short video per home-page section (data-how-video="verticals" etc.), with its 9 steps as chapters: tap a step to jump there.
   Put <div data-how-video></div> where it should appear and load /css/howvideo.css and this file.
   Colours come from the page: each page sets --hv-* to its own tokens (see howvideo.css). */
(function () {
  // [seconds, step, title]: where each step starts in the video
  var CHAPTERS = [
    [0, "", "Your space is sitting idle"],
    [43, "1", "Discover your space\u2019s potential"],
    [54, "2", "Connect with our assistant"],
    [66, "3", "Get your free feasibility report"],
    [81, "4", "Choose what works for you"],
    [99, "5", "Sign in, review and sign"],
    [111, "6", "Complete your KYC"],
    [121, "7", "Get your site ready"],
    [137, "8", "From survey to launch"],
    [156, "9", "Start earning every month"]
  ];
  var VIDEOS = { "verticals": { "src": "/media/rms-verticals.mp4", "poster": "/media/rms-verticals.jpg", "label": "Watch: the four verticals", "ch": [ [ 0, "", "Four parties, one site" ], [ 16, "1", "Space: the owner" ], [ 32, "2", "Business: the revenue" ], [ 51, "3", "Infrastructure: the setup" ], [ 67, "4", "Investment: the capital" ], [ 86, "5", "We line all four up" ] ] }, "businesses": { "src": "/media/rms-businesses.mp4", "poster": "/media/rms-businesses.jpg", "label": "Watch: the businesses we bring", "ch": [ [ 0, "", "One site, several earners" ], [ 12, "1", "Example: a roadside plot" ], [ 32, "2", "Eight earners, one site" ], [ 46, "3", "50+ B2B businesses" ], [ 64, "4", "20 B2C models" ], [ 81, "5", "How we match" ], [ 97, "6", "Idle vs operated" ] ] }, "funds": { "src": "/media/rms-funds.mp4", "poster": "/media/rms-funds.jpg", "label": "Watch: who funds the setup", "ch": [ [ 0, "", "No fixed rent" ], [ 10, "1", "The business itself" ], [ 22, "2", "The owner: 50%" ], [ 39, "3", "Investing partner: 25%" ], [ 55, "4", "Banks and lenders" ], [ 66, "5", "Your part: readiness" ], [ 87, "6", "Profit, paid monthly" ] ] }, "trust": { "src": "/media/rms-trust.mp4", "poster": "/media/rms-trust.jpg", "label": "Watch: your space stays yours", "ch": [ [ 0, "", "In plain English" ], [ 9, "1", "A mandate, not a lease" ], [ 20, "2", "You approve everything" ], [ 34, "3", "We carry operations" ], [ 54, "4", "Open books" ], [ 64, "5", "Free to list and sell" ], [ 78, "6", "What we need" ] ] }, "brands": { "src": "/media/rms-brands.mp4", "poster": "/media/rms-brands.jpg", "label": "Watch: for brands", "ch": [ [ 0, "", "Zero rent, live in weeks" ], [ 10, "1", "70:30 revenue share" ], [ 29, "2", "Locations you can’t lease alone" ], [ 41, "3", "We run the site" ], [ 55, "4", "A cluster, not a store" ], [ 68, "5", "How it works for brands" ] ] }, "faq": { "src": "/media/rms-faq.mp4", "poster": "/media/rms-faq.jpg", "label": "Watch: questions owners ask", "ch": [ [ 0, "", "Straight answers" ], [ 6, "1", "Is this a lease?" ], [ 19, "2", "Do I lose control?" ], [ 31, "3", "How much will I earn?" ], [ 46, "4", "Shortest period?" ], [ 59, "5", "What if I want to sell?" ], [ 70, "6", "I’m an NRI" ], [ 84, "7", "If a brand leaves" ], [ 99, "8", "Different from a broker?" ] ] } };
  // the 2026-12 section videos (words are in the video itself, so no chapter list)
  VIDEOS["verticals"] = { src: "/media/rms2-verticals.mp4", poster: "/media/rms2-verticals.jpg", ch: [] };
  VIDEOS["businesses"] = { src: "/media/rms2-businesses.mp4", poster: "/media/rms2-businesses.jpg", ch: [] };
  VIDEOS["how"] = { src: "/media/rms2-how.mp4", poster: "/media/rms2-how.jpg", ch: [] };
  VIDEOS["funds"] = { src: "/media/rms2-funds.mp4", poster: "/media/rms2-funds.jpg", ch: [] };
  VIDEOS["brands"] = { src: "/media/rms2-brands.mp4", poster: "/media/rms2-brands.jpg", ch: [] };
  VIDEOS["faq"] = { src: "/media/rms2-faq.mp4", poster: "/media/rms2-faq.jpg", ch: [] };
  VIDEOS[""] = { src: "/media/how-it-works-owners.mp4", poster: "/media/how-it-works-owners.jpg", ch: CHAPTERS };
  var mmss = function (s) { return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };

  function mount(el) {
    var V = VIDEOS[el.getAttribute("data-how-video") || ""] || VIDEOS[""], SRC = V.src, POSTER = V.poster, CHAPTERS = V.ch, lazy = !!el.getAttribute("data-how-video");
    var solo = !CHAPTERS.length;
    el.innerHTML = '<div class="hv' + (solo ? ' hv-solo' : '') + '"><div class="hv-player">' +
      '<video controls preload="' + (lazy ? "none" : "metadata") + '" playsinline poster="' + POSTER + '"><source src="' + SRC + '" type="video/mp4">' +
      'Your browser cannot play this video. <a href="' + SRC + '">Download it</a>.</video></div>' +
      (solo ? '</div>' : '<ol class="hv-ch" aria-label="Parts of the video">' + CHAPTERS.map(function (c, i) {
        return '<li><button type="button" data-i="' + i + '"><span class="hv-n">' + (c[1] || '\u2022') + '</span><span class="hv-t">' + c[2] + '</span><span class="hv-time">' + mmss(c[0]) + '</span></button></li>';
      }).join('') + '</ol></div>');
    if (solo) return;
    var video = el.querySelector('video'), buttons = el.querySelectorAll('.hv-ch button');
    el.querySelector('.hv-ch').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-i]');
      if (!b) return;
      var at = CHAPTERS[Number(b.dataset.i)][0];
      // a video not loaded yet (preload none) takes the jump once it knows its length
      if (video.readyState >= 1) video.currentTime = at; else { video.addEventListener('loadedmetadata', function () { video.currentTime = at; }, { once: true }); video.load(); }
      var p = video.play(); if (p && p.catch) p.catch(function () {});
    });
    // show which step is playing
    video.addEventListener('timeupdate', function () {
      var at = 0;
      CHAPTERS.forEach(function (c, i) { if (video.currentTime >= c[0]) at = i; });
      buttons.forEach(function (b, i) { b.setAttribute('aria-current', String(i === at && video.currentTime > 0)); });
    });
  }
  document.querySelectorAll('[data-how-video]').forEach(mount);
})();
