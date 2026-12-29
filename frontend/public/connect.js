(function () {
  var $ = function (i) { return document.getElementById(i); }, ua = navigator.userAgent, home = '', byAddress = '', moved = false;
  var os = /Android/.test(ua) ? 'android' : /iPhone|iPad/.test(ua) || (/Mac/.test(ua) && navigator.maxTouchPoints > 1) ? 'ios' : /Windows/.test(ua) ? 'windows' : 'other';
  document.querySelectorAll('[data-os]').forEach(function (e) { e.hidden = e.getAttribute('data-os') !== os; });
  function say(t, c) { $('state').textContent = t; $('state').className = 'state ' + (c || ''); }
  function show() { $('home').onclick = function () { remember('ip'); }; $('state').hidden = true; ['login', 'help', 'help2'].forEach(function (i) { $(i).hidden = false; }); }
  function remember(v) { try { if (v) localStorage.setItem('way', v); return localStorage.getItem('way'); } catch (e) { return null; } }
  // A small picture loads only if this device finds the server under that address and trusts it.
  function test(url, yes, no) {
    var p = new Image(), over = false, t = setTimeout(end, 2500);
    function end() { if (!over) { over = true; clearTimeout(t); no(); } }
    p.onerror = end; p.onload = function () { if (!over) { over = true; clearTimeout(t); yes(); } };
    p.src = url + '/ready.png?' + Date.now();
  }
  function go(url) { if (moved) return; moved = true; location.replace(url); }
  // Phones that were set up under the name keep it, because their registration belongs to it. All others use the IP address, which needs no name service.
  function probe() {
    if (!home || moved) return;
    var ip = function () { test(byAddress, function () { remember('ip'); go(byAddress); }, show); };
    if (remember() === 'ip') return ip();
    test(home, function () { remember('name'); go(home); }, ip);
  }
  addEventListener('pageshow', function (e) { if (e.persisted) { moved = false; probe(); } });
  document.addEventListener('visibilitychange', function () { if (!document.hidden) probe(); });
  fetch('/connect.json').then(function (r) { return r.json(); }).then(function (d) {
    home = d.home; byAddress = d.byAddress; $('home').href = byAddress; $('name').textContent = byAddress;
    document.querySelectorAll('.host').forEach(function (e) { e.textContent = byAddress.replace('https://', ''); });
    document.querySelectorAll('.ip').forEach(function (e) { e.textContent = d.ip; });
    if (d.allowed === false) { say('This device cannot use the Staff Portal from here.', 'bad'); $('blocked').hidden = false; home = ''; return; }
    probe();
  }).catch(function () { say('The school server did not answer. Try again.', 'bad'); });
})();
