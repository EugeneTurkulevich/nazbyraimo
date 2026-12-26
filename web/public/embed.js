/*
 * Збирайка: автопідгонка висоти iframe-віджета.
 * Підключення: <script async src="https://nazbyraimo.web.app/embed.js"></script>
 * Віджет повідомляє батьківській сторінці свою висоту (postMessage), скрипт виставляє її відповідному iframe.
 * Скрипт нічого не читає зі сторінки, крім самих iframe, і слухає лише повідомлення від свого сайту.
 */
;(function () {
  var script = document.currentScript
  var origin = null
  try {
    origin = script && script.src ? new URL(script.src).origin : null
  } catch (e) {
    origin = null
  }

  window.addEventListener('message', function (event) {
    var data = event.data
    if (!data || data.type !== 'zbyraika:height' || typeof data.height !== 'number') return
    if (origin && event.origin !== origin) return
    var frames = document.getElementsByTagName('iframe')
    for (var i = 0; i < frames.length; i++) {
      if (frames[i].contentWindow === event.source) {
        frames[i].style.height = Math.max(80, Math.ceil(data.height)) + 'px'
      }
    }
  })
})()
