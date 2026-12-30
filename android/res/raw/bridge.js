/* Inside the app a page cannot save or print by itself. This hands the finished file or the page over to the phone. */
(function () {
  if (window.__minaretApp || !window.MinaretApp) return;
  window.__minaretApp = true;
  var files = new Map(), make = URL.createObjectURL, drop = URL.revokeObjectURL, press = HTMLAnchorElement.prototype.click;
  URL.createObjectURL = function (o) { var u = make.call(URL, o); if (o instanceof Blob) files.set(u, o); return u; };
  URL.revokeObjectURL = function (u) { files.delete(u); drop.call(URL, u); };
  HTMLAnchorElement.prototype.click = function () {
    var blob = this.hasAttribute('download') && files.get(this.href), name = this.download;
    if (!blob) return press.call(this);
    var r = new FileReader();
    r.onload = function () { window.MinaretApp.save(String(r.result).split(',')[1] || '', name, blob.type || ''); };
    r.onerror = function () { window.MinaretApp.save('', name, ''); };
    r.readAsDataURL(blob);
  };
  window.print = function () { window.MinaretApp.print(document.title); };
})();
