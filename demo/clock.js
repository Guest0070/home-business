// The made-up data ends on the day the demo was built. Turning the calendar back to that day, but keeping the time,
// keeps "today", late payments and idle trucks sensible whenever someone opens it.
(function () {
  var Real = Date; var day = 86400000; var india = 19800000;
  var back = Math.max(0, Math.floor((Real.now() + india) / day) - Math.floor((DEMO_BUILT + india) / day)) * day;
  if (!back) return;
  function Demo() {
    var a = arguments;
    if (!(this instanceof Demo)) return new Real(Real.now() - back).toString();
    var made = a.length === 0 ? new Real(Real.now() - back) : a.length === 1 ? new Real(a[0]) : new Real(a[0], a[1], a[2] === undefined ? 1 : a[2], a[3] || 0, a[4] || 0, a[5] || 0, a[6] || 0);
    Object.setPrototypeOf(made, new.target ? new.target.prototype : Demo.prototype);
    return made;
  }
  Demo.prototype = Real.prototype; Demo.now = function () { return Real.now() - back; }; Demo.parse = Real.parse; Demo.UTC = Real.UTC;
  self.Date = Demo;
})();
