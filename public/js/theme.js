/* Applies the saved colour theme before first paint (loaded synchronously in <head>). */
try { if (localStorage.getItem('theme') === 'dark') document.documentElement.setAttribute('data-theme', 'dark'); } catch (e) {}
