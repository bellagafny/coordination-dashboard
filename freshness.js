// Data-freshness indicator for the Coordination dashboard (added 2026-12-03).
//
// SEPARATE from the refresh-validation banner (Refresh Status PASSED/FAILED):
// PASSED only says the last refresh was internally consistent -- not that it is
// recent. After the outages of 29/11 and 01/12/2026 the site showed "PASSED"
// with 3-day-old data and no warning.
//
// Computed in the BROWSER from the viewer's current time (Israel time), and
// re-evaluated every minute -- so it turns yellow/red even when nothing is
// being published any more. Two clocks are checked, the worst one wins:
//   - metadata.lastRefresh    : when the watcher last refreshed the data
//   - metadata.sourceFileTime : when Priority wrote the source file (falls back
//                               to lastRefresh for older JSON without the field)
// Thresholds (approved by the user, 2026-12-03): up to 60 min = OK,
// over 60 min = yellow warning, over 120 min = red warning.
// metadata.dataAsOf (time of the last STATUS CHANGE) is shown for information
// only: it legitimately stays still at night/weekends, so it is not alarmed on.
//
// The JSON is re-fetched every 5 minutes only to notice that newer data exists
// (then the line offers a page reload); the figures on the page are not
// re-rendered by this module.
var FRESHNESS = (function () {
  var WARN_MIN = 60;
  var ALERT_MIN = 120;
  var TICK_MS = 60 * 1000;
  var POLL_MS = 5 * 60 * 1000;
  var JSON_URL = 'dashboard_data.json';

  var shown = null;     // metadata currently on the page
  var latest = null;    // metadata most recently fetched
  var timers = [];

  // "DD/MM/YYYY HH:MM" (Israel wall-clock) -> minutes on a UTC-based scale
  function parse(s) {
    var m = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})$/.exec(String(s || '').trim());
    return m ? Date.UTC(+m[3], +m[2] - 1, +m[1], +m[4], +m[5]) / 60000 : null;
  }

  // The viewer's current time as Israel wall-clock, on the same scale.
  function nowIL(now) {
    var p = {};
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }).formatToParts(now || new Date()).forEach(function (x) { p[x.type] = x.value; });
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) / 60000;
  }

  function level(ageMin) {
    if (ageMin === null) return 'unknown';
    if (ageMin > ALERT_MIN) return 'alert';
    if (ageMin > WARN_MIN) return 'warn';
    return 'ok';
  }
  var RANK = { ok: 0, warn: 1, alert: 2, unknown: 3 };

  function ageText(min) {
    min = Math.max(0, Math.round(min));
    if (min < 60) return min + ' דק\'';
    var d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60), mm = min % 60;
    if (d > 0) return d + (d === 1 ? ' יום' : ' ימים') + (h ? ' ו-' + h + ' שע\'' : '');
    return h + ':' + (mm < 10 ? '0' : '') + mm + ' שע\'';
  }

  // Pure evaluation (also used by the tests).
  function evaluate(meta, now) {
    var n = nowIL(now);
    var refresh = meta ? parse(meta.lastRefresh) : null;
    var source = meta ? parse(meta.sourceFileTime) : null;
    var refreshAge = refresh === null ? null : Math.max(0, n - refresh);
    var sourceAge = source === null ? refreshAge : Math.max(0, n - source);
    var lr = level(refreshAge), ls = level(sourceAge);
    var lv = RANK[lr] >= RANK[ls] ? lr : ls;
    return { level: lv, refreshAge: refreshAge, sourceAge: sourceAge,
             hasSourceTime: source !== null };
  }

  function render() {
    var el = document.getElementById('freshLine');
    if (!el) return;
    if (!shown) {
      el.className = 'fresh fresh-alert';
      el.textContent = '⛔ לא ניתן לקבוע את עדכניות הנתונים (dashboard_data.json לא נטען)';
      return;
    }
    var r = evaluate(shown);
    var parts = [];
    if (r.level === 'unknown') {
      el.className = 'fresh fresh-alert';
      el.textContent = '⛔ לא ניתן לקבוע את עדכניות הנתונים (חסרה שעת רענון)';
      return;
    }
    var head = r.level === 'ok' ? '✔ הנתונים עדכניים'
      : r.level === 'warn' ? '⚠ הנתונים לא התעדכנו יותר משעה'
      : '⛔ הנתונים לא התעדכנו יותר משעתיים';
    parts.push(head);
    parts.push('רענון אחרון לפני ' + ageText(r.refreshAge));
    // ⁦...⁩ = left-to-right isolate: keeps "DD/MM/YYYY HH:MM" in order inside Hebrew text
    if (r.hasSourceTime) parts.push('קובץ המקור מפריוריטי הופק ב-⁦' + shown.sourceFileTime + '⁩ (לפני ' + ageText(r.sourceAge) + ')');
    if (r.level !== 'ok') parts.push('המספרים בדף אינם משקפים את המצב הנוכחי');
    el.className = 'fresh fresh-' + r.level;
    el.textContent = parts.join(' | ');
    if (latest && latest.lastRefresh && latest.lastRefresh !== shown.lastRefresh &&
        (parse(latest.lastRefresh) || 0) > (parse(shown.lastRefresh) || 0)) {
      var a = document.createElement('a');
      a.href = '#';
      a.className = 'fresh-reload';
      a.textContent = 'יש נתונים חדשים יותר (' + latest.lastRefresh + ') — רענון הדף';
      a.addEventListener('click', function (e) { e.preventDefault(); location.reload(); });
      el.appendChild(document.createTextNode(' | '));
      el.appendChild(a);
    }
  }

  function poll() {
    fetch(JSON_URL + '?fresh=' + Date.now(), { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (d) { latest = (d && d.metadata) || null; render(); })
      .catch(function () { /* keep judging by the clock */ });
  }

  function start(meta) {
    shown = meta || null;
    latest = null;
    timers.forEach(clearInterval);
    timers = [setInterval(render, TICK_MS)];
    if (shown) timers.push(setInterval(poll, POLL_MS));
    render();
  }

  return { start: start, evaluate: evaluate, ageText: ageText, WARN_MIN: WARN_MIN, ALERT_MIN: ALERT_MIN };
})();
