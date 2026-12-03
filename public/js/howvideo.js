/* "How it works for space owners" video with its 9 steps as chapters: tap a step to jump there.
   Put <div data-how-video></div> where it should appear and load /css/howvideo.css and this file.
   Colours come from the page: each page sets --hv-* to its own tokens (see howvideo.css). */
(function () {
  var SRC = '/media/how-it-works-owners.mp4', POSTER = '/media/how-it-works-owners.jpg';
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
  var mmss = function (s) { return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };

  function mount(el) {
    el.innerHTML = '<div class="hv"><div class="hv-player">' +
      '<video controls preload="metadata" playsinline poster="' + POSTER + '"><source src="' + SRC + '" type="video/mp4">' +
      'Your browser cannot play this video. <a href="' + SRC + '">Download it</a>.</video></div>' +
      '<ol class="hv-ch" aria-label="Steps in the video">' + CHAPTERS.map(function (c, i) {
        return '<li><button type="button" data-i="' + i + '"><span class="hv-n">' + (c[1] || '\u2022') + '</span><span class="hv-t">' + c[2] + '</span><span class="hv-time">' + mmss(c[0]) + '</span></button></li>';
      }).join('') + '</ol></div>';
    var video = el.querySelector('video'), buttons = el.querySelectorAll('.hv-ch button');
    el.querySelector('.hv-ch').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-i]');
      if (!b) return;
      video.currentTime = CHAPTERS[Number(b.dataset.i)][0];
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
