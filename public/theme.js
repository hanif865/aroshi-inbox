/* Set theme before paint to avoid a flash of the wrong theme */
(function () {
  try {
    var t = localStorage.getItem('aroshi-theme');
    if (t !== 'light' && t !== 'dark') {
      t = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
    document.documentElement.setAttribute('data-theme', t);
  } catch (e) {}
})();
