document.getElementById('address').textContent = location.origin;
document.getElementById('connect').href = 'coaltms://connect?server=' + encodeURIComponent(location.origin);
fetch('/coal-tms.apk', { method: 'HEAD' }).then(function (r) { if (!r.ok) { document.getElementById('get').hidden = true; document.getElementById('none').hidden = false; } }).catch(function () {});
